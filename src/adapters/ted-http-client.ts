import { gotScraping } from 'got-scraping';
import {
  toIso3Country,
  type FilterCriteria,
  type NormalizedTender,
} from '../domain/tender-schema.js';
import { normalizeCpvCode } from '../domain/cpv.js';
import { parseTedSearchResponse } from '../domain/ted-parser.js';
import { parseAwardSearchResponse } from '../domain/award-parser.js';
import {
  AWARD_NOTICE_TYPES,
  isCallForCompetitionType,
  type AwardNotice,
  type ContractNoticeLink,
} from '../domain/award-schema.js';
import {
  classifyPreviousNoticeRef,
  isPublicationNumber,
  isUuid,
  pickEarliestNotice,
  sanitizeQueryString,
} from '../domain/contract-notice-link.js';
import type { AwardSource } from '../ports/award-source.js';
import type { TenderSource } from '../ports/tender-source.js';

const DEFAULT_TED_BASE_URL = 'https://api.ted.europa.eu/v3/notices/search';
const TED_NOTICE_FIELDS = [
  'publication-number',
  'notice-title',
  'buyer-name',
  'buyer-country',
  'classification-cpv',
  'estimated-value-glo',
  'estimated-value-cur-glo',
  'estimated-value-lot',
  'estimated-value-cur-lot',
  'publication-date',
  'deadline-receipt-tender-date-lot',
  'links',
] as const;

const TED_AWARD_FIELDS = [
  'publication-number',
  'notice-type',
  'notice-title',
  'buyer-name',
  'buyer-country',
  'buyer-identifier',
  'classification-cpv',
  'publication-date',
  'procedure-type',
  'procedure-identifier',
  'previous-notice-id-proc',
  'internal-identifier-proc',
  'result-lot-identifier',
  'BT-142-LotResult',
  'winner-name',
  'winner-country',
  'winner-identifier',
  'winner-size',
  'winner-decision-date',
  'tender-value',
  'tender-value-cur',
  'result-value-notice',
  'result-value-cur-notice',
  'framework-value-notice',
  'result-framework-maximum-value-notice',
  'BT-709-LotResult',
  'framework-agreement-lot',
  'received-submissions-type-val',
  'received-submissions-type-code',
  'organisation-name-tenderer',
  'links',
] as const;

/** Call-for-competition types searched by the internal-reference fallback. */
const CONTRACT_NOTICE_TYPES =
  'cn-standard cn-social cn-desg pin-cfc-standard pin-cfc-social qu-sy subco';

/** TED Search API v3 limits (verified 2026-11-29). */
const MAX_PAGE_LIMIT = 250;
const MAX_SEARCH_WINDOW = 15_000;
const LOOKUP_PAGE_LIMIT = 100;
const LOOKUP_MAX_PAGES = 10;
const PROCEDURE_BATCH = 40;
const NOTICE_BATCH = 50;

const RETRYABLE_STATUS_CODES = new Set([429, 500, 502, 503, 504]);

export interface TedHttpClientOptions {
  baseUrl?: string;
  pageSize?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  /** Per-request timeout (ms). */
  timeoutMs?: number;
  /** Upper bound for a server-requested Retry-After wait (ms). */
  maxRetryAfterMs?: number;
  /** page x limit window before switching to ITERATION pagination. */
  searchWindow?: number;
  /** Injectable sleep (tests). */
  sleep?: (ms: number) => Promise<void>;
  /** Warning sink for non-fatal lookup failures. */
  warn?: (message: string) => void;
}

function buildTedExpertQuery(criteria: FilterCriteria): string {
  const clauses: string[] = [];

  if (criteria.countries.length > 0) {
    const iso3List = criteria.countries.map((c) => toIso3Country(c) ?? c.toUpperCase()).join(' ');
    clauses.push(`buyer-country IN (${iso3List})`);
  }

  if (criteria.cpvCodes.length > 0) {
    clauses.push(`classification-cpv IN (${criteria.cpvCodes.map(normalizeCpvCode).join(' ')})`);
  }

  if (criteria.minBudget !== undefined) {
    clauses.push(
      `(estimated-value-glo >= ${criteria.minBudget} OR estimated-value-lot >= ${criteria.minBudget})`,
    );
  }

  if (criteria.maxBudget !== undefined) {
    clauses.push(
      `(estimated-value-glo <= ${criteria.maxBudget} OR estimated-value-lot <= ${criteria.maxBudget})`,
    );
  }

  if (criteria.publishedFrom !== undefined) {
    clauses.push(`publication-date >= ${criteria.publishedFrom.replaceAll('-', '')}`);
  }

  if (criteria.publishedTo !== undefined) {
    clauses.push(`publication-date <= ${criteria.publishedTo.replaceAll('-', '')}`);
  }

  if (criteria.minDeadline !== undefined) {
    clauses.push(`deadline-receipt-tender-date-lot >= ${criteria.minDeadline.replaceAll('-', '')}`);
  }

  if (criteria.maxDeadline !== undefined) {
    clauses.push(`deadline-receipt-tender-date-lot <= ${criteria.maxDeadline.replaceAll('-', '')}`);
  }

  const baseQuery = clauses.length > 0 ? clauses.join(' AND ') : 'publication-date >= 20250101';
  return `${baseQuery} SORT BY publication-date DESC`;
}

/** Award query: eForms CAN types; budget on awarded values; deadlines do not apply to awards. */
function buildTedAwardQuery(criteria: FilterCriteria): string {
  const clauses: string[] = [`notice-type IN (${AWARD_NOTICE_TYPES.join(' ')})`];

  if (criteria.countries.length > 0) {
    const iso3List = criteria.countries.map((c) => toIso3Country(c) ?? c.toUpperCase()).join(' ');
    clauses.push(`buyer-country IN (${iso3List})`);
  }
  if (criteria.cpvCodes.length > 0) {
    clauses.push(`classification-cpv IN (${criteria.cpvCodes.map(normalizeCpvCode).join(' ')})`);
  }
  if (criteria.minBudget !== undefined) {
    clauses.push(
      `(result-value-notice >= ${criteria.minBudget} OR tender-value >= ${criteria.minBudget})`,
    );
  }
  if (criteria.maxBudget !== undefined) {
    clauses.push(
      `(result-value-notice <= ${criteria.maxBudget} OR tender-value <= ${criteria.maxBudget})`,
    );
  }
  if (criteria.publishedFrom !== undefined) {
    clauses.push(`publication-date >= ${criteria.publishedFrom.replaceAll('-', '')}`);
  }
  if (criteria.publishedTo !== undefined) {
    clauses.push(`publication-date <= ${criteria.publishedTo.replaceAll('-', '')}`);
  }

  return `${clauses.join(' AND ')} SORT BY publication-date DESC`;
}

async function defaultSleep(ms: number): Promise<void> {
  if (ms <= 0) {
    return;
  }
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/** Parses a Retry-After header (delta-seconds or HTTP date) into milliseconds. */
function parseRetryAfter(header: string | string[] | undefined): number | null {
  const value = Array.isArray(header) ? header[0] : header;
  if (!value) {
    return null;
  }
  const seconds = Number(value.trim());
  if (Number.isFinite(seconds) && seconds >= 0) {
    return seconds * 1000;
  }
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, date - Date.now());
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

function stringList(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value];
  }
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

interface LookupNotice {
  publicationNumber: string;
  noticeType: string;
  procedureId: string | null;
  noticeIdentifier: string | null;
  buyerIds: string[];
}

function toLookupNotices(payload: unknown): LookupNotice[] {
  const notices =
    typeof payload === 'object' &&
    payload !== null &&
    Array.isArray((payload as { notices?: unknown }).notices)
      ? (payload as { notices: unknown[] }).notices
      : [];
  return notices.flatMap((raw) => {
    if (typeof raw !== 'object' || raw === null) {
      return [];
    }
    const n = raw as Record<string, unknown>;
    const publicationNumber = stringList(n['publication-number'])[0];
    if (!publicationNumber) {
      return [];
    }
    return [
      {
        publicationNumber,
        noticeType: stringList(n['notice-type'])[0] ?? '',
        procedureId: stringList(n['procedure-identifier'])[0]?.toLowerCase() ?? null,
        noticeIdentifier: stringList(n['notice-identifier'])[0]?.toLowerCase() ?? null,
        buyerIds: stringList(n['buyer-identifier']),
      },
    ];
  });
}

export class TedHttpClient implements TenderSource, AwardSource {
  private readonly baseUrl: string;
  private readonly pageSize: number;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;
  private readonly timeoutMs: number;
  private readonly maxRetryAfterMs: number;
  private readonly searchWindow: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly warn: (message: string) => void;

  constructor(options: TedHttpClientOptions = {}) {
    this.baseUrl = options.baseUrl ?? DEFAULT_TED_BASE_URL;
    this.pageSize = Math.min(Math.max(1, options.pageSize ?? 50), MAX_PAGE_LIMIT);
    this.maxRetries = options.maxRetries ?? 3;
    this.retryDelayMs = options.retryDelayMs ?? 500;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.maxRetryAfterMs = options.maxRetryAfterMs ?? 60_000;
    this.searchWindow = options.searchWindow ?? MAX_SEARCH_WINDOW;
    this.sleep = options.sleep ?? defaultSleep;
    this.warn = options.warn ?? ((message) => console.warn(message));
  }

  async searchTenders(criteria: FilterCriteria): Promise<NormalizedTender[]> {
    const query = buildTedExpertQuery(criteria);
    const scope =
      criteria.publishedFrom !== undefined || criteria.publishedTo !== undefined ? 'ALL' : 'ACTIVE';
    const collected: NormalizedTender[] = [];
    // Constant limit: TED pages are page x limit windows, a smaller last limit would overlap.
    const limit = Math.min(this.pageSize, criteria.maxItems);
    let page = 1;

    while (collected.length < criteria.maxItems) {
      const payload = await this.postSearch({
        query,
        fields: [...TED_NOTICE_FIELDS],
        limit,
        page,
        scope,
      });

      const { tenders } = parseTedSearchResponse(payload);
      if (tenders.length === 0) {
        break;
      }

      collected.push(...tenders);
      if (tenders.length < limit) {
        break;
      }

      page += 1;
    }

    return collected.slice(0, criteria.maxItems);
  }

  async getTenderById(tenderId: string): Promise<NormalizedTender | null> {
    const sanitizedId = tenderId.trim().replace(/[^a-zA-Z0-9-]/g, '');
    if (sanitizedId.length === 0) {
      return null;
    }

    const payload = await this.postSearch({
      query: `publication-number = "${sanitizedId}"`,
      fields: [...TED_NOTICE_FIELDS],
      limit: 1,
      page: 1,
      scope: 'ALL',
    });

    const { tenders } = parseTedSearchResponse(payload);
    return tenders[0] ?? null;
  }

  async *searchAwards(criteria: FilterCriteria): AsyncIterable<AwardNotice[]> {
    const query = buildTedAwardQuery(criteria);
    const limit = Math.min(this.pageSize, criteria.maxItems);
    const useIteration = criteria.maxItems > this.searchWindow;
    let emitted = 0;
    let page = 1;
    let token: string | null = null;

    while (emitted < criteria.maxItems) {
      const body: Record<string, unknown> = {
        query,
        fields: [...TED_AWARD_FIELDS],
        limit,
        scope: 'ALL',
      };
      if (useIteration) {
        body.paginationMode = 'ITERATION';
        if (token) {
          body.iterationNextToken = token;
        }
      } else {
        body.page = page;
      }

      const parsed = parseAwardSearchResponse(await this.postSearch(body));
      if (parsed.notices.length === 0) {
        break;
      }
      const batch = parsed.notices.slice(0, criteria.maxItems - emitted);
      emitted += batch.length;
      yield batch;

      if (useIteration) {
        token = parsed.iterationNextToken;
        if (!token) {
          break;
        }
      } else {
        if (parsed.notices.length < limit || (page + 1) * limit > this.searchWindow) {
          break;
        }
        page += 1;
      }
    }
  }

  async fetchNoticeXml(notice: Pick<AwardNotice, 'noticeId' | 'xmlUrl'>): Promise<string> {
    const safeId = notice.noticeId.replace(/[^0-9-]/g, '');
    const url = notice.xmlUrl.startsWith('https://ted.europa.eu/')
      ? notice.xmlUrl
      : `https://ted.europa.eu/en/notice/${safeId}/xml`;
    return this.withRetry(`TED notice XML ${safeId}`, async () => {
      const response = await gotScraping.get(url, {
        headers: { Accept: 'application/xml' },
        http2: false,
        retry: { limit: 0 },
        throwHttpErrors: false,
        timeout: { request: this.timeoutMs },
      });
      return { statusCode: response.statusCode, headers: response.headers, body: response.body };
    });
  }

  async resolveContractNotices(
    notices: readonly AwardNotice[],
  ): Promise<Map<string, ContractNoticeLink>> {
    const links = new Map<string, ContractNoticeLink>();
    const unresolved = () => notices.filter((n) => !links.has(n.noticeId));

    // 1. procedure-identifier (BT-04), batched.
    const procedureIds = [
      ...new Set(
        notices
          .map((n) => n.procedureId?.toLowerCase())
          .filter((id): id is string => !!id && isUuid(id)),
      ),
    ];
    const byProcedure = new Map<string, LookupNotice[]>();
    for (const ids of chunk(procedureIds, PROCEDURE_BATCH)) {
      const found = await this.lookup(`procedure-identifier IN (${ids.join(' ')})`, [
        'publication-number',
        'notice-type',
        'procedure-identifier',
      ]);
      for (const n of found) {
        if (n.procedureId) {
          byProcedure.set(n.procedureId, [...(byProcedure.get(n.procedureId) ?? []), n]);
        }
      }
    }
    for (const notice of notices) {
      const candidates = (byProcedure.get(notice.procedureId?.toLowerCase() ?? '') ?? [])
        .filter(
          (n) => isCallForCompetitionType(n.noticeType) && n.publicationNumber !== notice.noticeId,
        )
        .map((n) => n.publicationNumber);
      const earliest = pickEarliestNotice(candidates);
      if (earliest) {
        links.set(notice.noticeId, { contractNoticeId: earliest, method: 'procedure-id' });
      }
    }

    // 2. previous-notice-id-proc (OPP-090), both formats, batched.
    const refsByNotice = new Map(
      unresolved().map((n) => [
        n.noticeId,
        n.previousNoticeRefs.map(classifyPreviousNoticeRef).filter((r) => r !== null),
      ]),
    );
    const allRefs = [...refsByNotice.values()].flat();
    const publicationNumbers = [
      ...new Set(allRefs.filter((r) => r.kind === 'publication-number').map((r) => r.value)),
    ];
    const noticeIdentifiers = [
      ...new Set(allRefs.filter((r) => r.kind === 'notice-identifier').map((r) => r.value)),
    ];
    const typeByPublication = new Map<string, string>();
    const publicationByIdentifier = new Map<string, LookupNotice>();
    for (const ids of chunk(publicationNumbers, NOTICE_BATCH)) {
      for (const n of await this.lookup(`publication-number IN (${ids.join(' ')})`, [
        'publication-number',
        'notice-type',
      ])) {
        typeByPublication.set(n.publicationNumber, n.noticeType);
      }
    }
    for (const ids of chunk(noticeIdentifiers, PROCEDURE_BATCH)) {
      const found = await this.lookup(`notice-identifier IN (${ids.join(' ')})`, [
        'publication-number',
        'notice-type',
        'notice-identifier',
      ]);
      for (const n of found) {
        if (n.noticeIdentifier) {
          publicationByIdentifier.set(n.noticeIdentifier, n);
        }
      }
    }
    for (const [noticeId, refs] of refsByNotice) {
      for (const ref of refs) {
        let candidate: string | null;
        if (ref.kind === 'publication-number') {
          const type = typeByPublication.get(ref.value);
          candidate = type && isCallForCompetitionType(type) ? ref.value : null;
        } else {
          const n = publicationByIdentifier.get(ref.value);
          candidate = n && isCallForCompetitionType(n.noticeType) ? n.publicationNumber : null;
        }
        if (candidate) {
          links.set(noticeId, { contractNoticeId: candidate, method: 'previous-notice' });
          break;
        }
      }
    }

    // 3. internal-identifier-proc (BT-22) + buyer-identifier match, one query per notice.
    for (const notice of unresolved()) {
      const reference = notice.internalReference
        ? sanitizeQueryString(notice.internalReference)
        : '';
      if (reference.length === 0 || notice.buyerNationalIds.length === 0) {
        continue;
      }
      const found = await this.lookup(
        `internal-identifier-proc = "${reference}" AND notice-type IN (${CONTRACT_NOTICE_TYPES})`,
        ['publication-number', 'notice-type', 'buyer-identifier'],
        5,
      );
      const buyers = new Set(notice.buyerNationalIds);
      const matches = found
        .filter(
          (n) => isCallForCompetitionType(n.noticeType) && n.buyerIds.some((b) => buyers.has(b)),
        )
        .map((n) => n.publicationNumber);
      const earliest = pickEarliestNotice(matches);
      if (earliest) {
        links.set(notice.noticeId, { contractNoticeId: earliest, method: 'internal-ref' });
      }
    }

    return links;
  }

  /** Lookup query for the contract-notice cascade: paginated, never throws (logs and returns []). */
  private async lookup(
    query: string,
    fields: string[],
    limit = LOOKUP_PAGE_LIMIT,
  ): Promise<LookupNotice[]> {
    const out: LookupNotice[] = [];
    try {
      for (let page = 1; page <= LOOKUP_MAX_PAGES; page += 1) {
        const found = toLookupNotices(
          await this.postSearch({ query, fields, limit, page, scope: 'ALL' }),
        );
        out.push(...found.filter((n) => isPublicationNumber(n.publicationNumber)));
        if (found.length < limit) {
          break;
        }
      }
    } catch (err) {
      this.warn(
        `Contract-notice lookup failed (${query.slice(0, 60)}...): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return out;
  }

  private async postSearch(body: Record<string, unknown>): Promise<unknown> {
    const raw = await this.withRetry('TED API', async () => {
      const response = await gotScraping.post(this.baseUrl, {
        json: body,
        headers: {
          Accept: 'application/json',
        },
        http2: false,
        retry: { limit: 0 },
        throwHttpErrors: false,
        timeout: { request: this.timeoutMs },
      });
      return { statusCode: response.statusCode, headers: response.headers, body: response.body };
    });
    return JSON.parse(raw) as unknown;
  }

  /** Runs a request with retries on 429/5xx and network errors, honouring Retry-After. */
  private async withRetry(
    label: string,
    send: () => Promise<{
      statusCode: number;
      headers: Record<string, string | string[] | undefined>;
      body: string;
    }>,
  ): Promise<string> {
    let lastError: unknown;

    for (let attempt = 1; attempt <= this.maxRetries; attempt += 1) {
      let waitMs = this.retryDelayMs * attempt;
      let response: Awaited<ReturnType<typeof send>>;
      try {
        response = await send();
      } catch (err) {
        // network error or timeout: retryable
        lastError = err;
        if (attempt === this.maxRetries) {
          throw err;
        }
        await this.sleep(waitMs);
        continue;
      }

      if (response.statusCode >= 200 && response.statusCode < 300) {
        return response.body;
      }

      const error = new Error(`${label} responded with HTTP ${response.statusCode}`);
      if (!RETRYABLE_STATUS_CODES.has(response.statusCode) || attempt === this.maxRetries) {
        throw error;
      }
      lastError = error;
      const retryAfter = parseRetryAfter(response.headers['retry-after']);
      if (retryAfter !== null) {
        waitMs = Math.min(retryAfter, this.maxRetryAfterMs);
      }

      await this.sleep(waitMs);
    }

    throw lastError instanceof Error ? lastError : new Error(`${label} request failed`);
  }
}
