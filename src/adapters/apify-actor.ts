import { Actor } from 'apify';
import {
  applyContractNoticeLink,
  isChargeableAward,
  legacyRangeWarning,
  parseRunOptions,
  type AwardNotice,
  type ContractNoticeLink,
  type RunOptions,
} from '../domain/award-schema.js';
import { applyXmlLotDetail, parseEformsAwardXml } from '../domain/eforms-award-xml-parser.js';
import { filterAndDeduplicateTenders } from '../domain/tender-filter.js';
import { parseActorInput, type NormalizedTender } from '../domain/tender-schema.js';
import type { AwardSource } from '../ports/award-source.js';
import type { BillingEventName, BillingMeter } from '../ports/billing-meter.js';
import type { TenderSource } from '../ports/tender-source.js';
import { TedHttpClient } from './ted-http-client.js';

/** Parallel XML downloads per search page (TED has no documented rate limit: stay polite). */
const XML_CONCURRENCY = 3;

export interface ExtractionDependencies {
  source: TenderSource;
  billing: BillingMeter;
  pushData: (items: NormalizedTender[]) => Promise<void>;
}

export interface AwardExtractionDependencies {
  awardSource: AwardSource;
  billing: BillingMeter;
  pushData: (items: AwardNotice[]) => Promise<void>;
  log?: (message: string) => void;
}

export interface RunDependencies {
  source: TenderSource;
  awardSource?: AwardSource;
  billing: BillingMeter;
  pushData: (items: Array<NormalizedTender | AwardNotice>) => Promise<void>;
  log?: (message: string) => void;
}

/**
 * Validates input, queries TenderSource, filters/deduplicates, pushes to dataset, and charges PPE events.
 */
export async function runTenderExtraction(
  rawInput: unknown,
  deps: ExtractionDependencies,
): Promise<NormalizedTender[]> {
  const criteria = parseActorInput(rawInput);
  const rawTenders = await deps.source.searchTenders(criteria);
  const tenders = filterAndDeduplicateTenders(rawTenders, criteria);

  if (tenders.length > 0) {
    await deps.pushData(tenders);
    await deps.billing.charge('tender-extracted', tenders.length);
  }

  return tenders;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function withLotDetail(
  notice: AwardNotice,
  source: AwardSource,
  log: (message: string) => void,
): Promise<AwardNotice> {
  // XML only where the flat search arrays cannot be aligned per lot.
  if (notice.lots.length <= 1 || notice.awardedLotCount === 0) {
    return notice;
  }
  try {
    const lots = parseEformsAwardXml(await source.fetchNoticeXml(notice));
    if (!lots) {
      throw new Error('notice XML has no eForms NoticeResult');
    }
    return applyXmlLotDetail(notice, lots);
  } catch (err) {
    const message = errorMessage(err);
    log(
      `Lot detail unavailable for ${notice.noticeId}: ${message} (record kept with search detail, not charged)`,
    );
    return { ...notice, lotDetailError: message };
  }
}

async function mapInOrder<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += concurrency) {
    results.push(...(await Promise.all(items.slice(i, i + concurrency).map(fn))));
  }
  return results;
}

/**
 * Award mode: streams contract award notices page by page, enriches them (lot detail via XML for
 * multi-lot notices, link to the original contract notice), then pushes and charges one record at
 * a time so a later failure never loses or double-charges earlier records.
 */
export async function runAwardExtraction(
  rawInput: unknown,
  deps: AwardExtractionDependencies,
): Promise<AwardNotice[]> {
  const criteria = parseActorInput(rawInput);
  const options: RunOptions = parseRunOptions(rawInput);
  const log = deps.log ?? ((message: string) => console.warn(message));

  const legacy = legacyRangeWarning(criteria.publishedFrom, criteria.publishedTo);
  if (legacy) {
    log(legacy);
  }
  if (criteria.minDeadline !== undefined || criteria.maxDeadline !== undefined) {
    log(
      'minDeadline/maxDeadline are ignored for award notices (no submission deadline after award).',
    );
  }

  const seen = new Set<string>();
  const records: AwardNotice[] = [];

  for await (const page of deps.awardSource.searchAwards(criteria)) {
    const fresh = page.filter((n) => {
      if (seen.has(n.noticeId)) {
        return false;
      }
      seen.add(n.noticeId);
      return true;
    });
    const batch = fresh.slice(0, criteria.maxItems - records.length);
    if (batch.length === 0) {
      continue;
    }

    let links = new Map<string, ContractNoticeLink>();
    if (options.resolveContractNotice) {
      try {
        links = await deps.awardSource.resolveContractNotices(batch);
      } catch (err) {
        log(`Contract-notice linking skipped for this page: ${errorMessage(err)}`);
      }
    }

    const enriched = options.lotDetail
      ? await mapInOrder(batch, XML_CONCURRENCY, (n) => withLotDetail(n, deps.awardSource, log))
      : batch;

    for (const notice of enriched) {
      const record = applyContractNoticeLink(notice, links.get(notice.noticeId));
      await deps.pushData([record]);
      if (isChargeableAward(record)) {
        await deps.billing.charge('award-notice', 1);
      }
      records.push(record);
    }

    if (records.length >= criteria.maxItems) {
      break;
    }
  }

  return records;
}

/** Dispatches the batch run on `noticeKind` (default `competition`, the original behaviour). */
export async function runExtraction(rawInput: unknown, deps: RunDependencies): Promise<void> {
  const { noticeKind } = parseRunOptions(rawInput);
  if (noticeKind === 'award') {
    if (!deps.awardSource) {
      throw new Error('noticeKind "award" requires an award source');
    }
    await runAwardExtraction(rawInput, {
      awardSource: deps.awardSource,
      billing: deps.billing,
      pushData: deps.pushData,
      log: deps.log,
    });
    return;
  }
  await runTenderExtraction(rawInput, {
    source: deps.source,
    billing: deps.billing,
    pushData: deps.pushData,
  });
}

/**
 * Creates a BillingMeter backed by Apify Actor.charge() for Pay-Per-Event monetization.
 */
export function createApifyBillingMeter(): BillingMeter {
  return {
    async charge(eventName: BillingEventName, count = 1): Promise<void> {
      await Actor.charge({ eventName, count });
    },
  };
}

/**
 * Runs the standard batch Apify Actor extraction mode.
 */
export async function runActorMode(): Promise<void> {
  const input = await Actor.getInput();
  const client = new TedHttpClient();
  const billing = createApifyBillingMeter();

  await runExtraction(input, {
    source: client,
    awardSource: client,
    billing,
    pushData: async (items) => {
      await Actor.pushData(items);
    },
  });
}
