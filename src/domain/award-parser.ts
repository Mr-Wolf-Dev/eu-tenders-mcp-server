import {
  isPlaceholderValue,
  type AwardLot,
  type AwardNotice,
  type AwardWinner,
  type LotStatus,
  type LotWinner,
} from './award-schema.js';
import {
  extractFirstString,
  isRecord,
  parseCpvCodes,
  pickPreferredText,
  resolveDocumentUrl,
  stripTimezoneToIsoDate,
} from './ted-parser.js';
import { toIso2Country } from './tender-schema.js';

const STATUS_BY_CODE: Record<string, LotStatus> = {
  'selec-w': 'awarded',
  'clos-nw': 'no-award',
  'open-nw': 'open',
};

/** Received-submission statistic codes, in order of preference (BT-760). */
const SUBMISSION_CODES = ['tenders', 't-esubm'] as const;

export function lotStatusFromCode(code: string | null | undefined): LotStatus {
  return (code && STATUS_BY_CODE[code.trim()]) || 'unknown';
}

export function normalizeCountry(code: string | null | undefined): string | null {
  if (!code || code.trim().length === 0) {
    return null;
  }
  return toIso2Country(code) ?? code.trim().toUpperCase();
}

export function parseAmount(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function strings(value: unknown): string[] {
  if (typeof value === 'string') {
    return value.trim().length > 0 ? [value.trim()] : [];
  }
  if (Array.isArray(value)) {
    return value
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .map((v) => v.trim());
  }
  return [];
}

/** Language map (`{ ita: [...] }`) to the list in the preferred language (English first). */
function preferredList(value: unknown): string[] {
  if (!isRecord(value)) {
    return strings(value);
  }
  for (const key of ['eng', 'ENG']) {
    const list = strings(value[key]);
    if (list.length > 0) {
      return list;
    }
  }
  for (const candidate of Object.values(value)) {
    const list = strings(candidate);
    if (list.length > 0) {
      return list;
    }
  }
  return [];
}

function dedupe(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function meaningful(value: number | null): number | null {
  return value !== null && !isPlaceholderValue(value) ? value : null;
}

function roundCents(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Aligns a flat per-notice array to the lots. TED search arrays are not lot-aligned in general:
 * a value is mapped only when the array length matches all lots or exactly the awarded lots.
 */
function alignToLots<T>(
  values: readonly T[],
  lotCount: number,
  awardedIdx: readonly number[],
): (T | null)[] {
  const out: (T | null)[] = Array.from({ length: lotCount }, () => null);
  if (values.length === lotCount) {
    values.forEach((v, i) => {
      out[i] = v;
    });
  } else if (values.length > 0 && values.length === awardedIdx.length) {
    awardedIdx.forEach((lotIndex, i) => {
      out[lotIndex] = values[i] ?? null;
    });
  }
  return out;
}

function receivedSubmissionsByLot(
  raw: Record<string, unknown>,
  lotCount: number,
  awardedIdx: readonly number[],
): (number | null)[] {
  const codes = strings(raw['received-submissions-type-code']);
  const vals = strings(raw['received-submissions-type-val']);
  const code = SUBMISSION_CODES.find((c) => codes.includes(c));
  if (!code || codes.length !== vals.length) {
    return Array.from({ length: lotCount }, () => null);
  }
  const selected = codes
    .map((c, i) => (c === code ? parseAmount(vals[i]) : undefined))
    .filter((v): v is number | null => v !== undefined);
  if (lotCount === 1) {
    return [selected[0] ?? null];
  }
  return alignToLots(selected, lotCount, awardedIdx);
}

function buildWinnersFlat(raw: Record<string, unknown>): AwardWinner[] {
  const ids = strings(raw['winner-identifier']);
  const countries = strings(raw['winner-country']);
  const sizes = strings(raw['winner-size']);
  const orgNames = preferredList(raw['organisation-name-tenderer']);
  const winnerNames = dedupe(preferredList(raw['winner-name']));
  const n = ids.length;
  const countryAt = (i: number) => (countries.length === n ? normalizeCountry(countries[i]) : null);
  const sizeAt = (i: number) => (sizes.length === n ? (sizes[i] ?? null) : null);

  if (n > 0 && orgNames.length === n) {
    // organisation-name-tenderer, winner-identifier, winner-country and winner-size are per organisation
    return ids.map((id, i) => ({
      name: orgNames[i] ?? null,
      country: countryAt(i),
      nationalId: id,
      size: sizeAt(i),
    }));
  }
  if (n <= 1 && winnerNames.length <= 1 && (n === 1 || winnerNames.length === 1)) {
    return [
      {
        name: winnerNames[0] ?? orgNames[0] ?? null,
        country: n === 1 ? countryAt(0) : normalizeCountry(countries[0]),
        nationalId: ids[0] ?? null,
        size: n === 1 ? sizeAt(0) : (sizes[0] ?? null),
      },
    ];
  }
  // Names and identifiers cannot be paired safely: keep the names only.
  return winnerNames.map((name) => ({ name, country: null, nationalId: null, size: null }));
}

function sumMeaningful(values: readonly (number | null)[]): number | null {
  const kept = values.filter((v): v is number => v !== null && !isPlaceholderValue(v));
  return kept.length > 0 ? roundCents(kept.reduce((a, b) => a + b, 0)) : null;
}

function buildLots(
  raw: Record<string, unknown>,
  winnersFlat: readonly AwardWinner[],
  currency: string | null,
): AwardLot[] {
  const lotIds = strings(raw['result-lot-identifier']);
  const statusCodes = strings(raw['BT-142-LotResult'] ?? raw['winner-selection-status']);
  const lotCount = Math.max(lotIds.length, statusCodes.length);
  const statuses = Array.from({ length: lotCount }, (_, i) => lotStatusFromCode(statusCodes[i]));
  const awardedIdx = statuses.flatMap((s, i) => (s === 'awarded' ? [i] : []));

  const tenderValues = strings(raw['tender-value']).map(parseAmount);
  const frameworkMax = alignToLots(
    strings(raw['BT-709-LotResult']).map(parseAmount),
    lotCount,
    awardedIdx,
  );
  const submissions = receivedSubmissionsByLot(raw, lotCount, awardedIdx);

  // Winners per lot are attributable from the flat arrays only in two safe cases.
  const singleLot = lotCount === 1;
  const singleWinner = winnersFlat.length === 1;
  const valuesByAwardedLot: (number | null)[][] = awardedIdx.map(() => []);
  if (singleLot) {
    valuesByAwardedLot[0] = tenderValues;
  } else if (singleWinner && tenderValues.length === awardedIdx.length) {
    awardedIdx.forEach((_, i) => {
      valuesByAwardedLot[i] = [tenderValues[i] ?? null];
    });
  }

  return statuses.map((status, i) => {
    const awardedPos = awardedIdx.indexOf(i);
    const lotValues = awardedPos >= 0 ? (valuesByAwardedLot[awardedPos] ?? []) : [];
    const value = sumMeaningful(lotValues);
    let winners: LotWinner[] = [];
    if (status === 'awarded' && (singleLot || singleWinner)) {
      winners = winnersFlat.map((w) => ({
        ...w,
        tenderValue: winnersFlat.length === 1 ? value : null,
      }));
    }
    return {
      lotId: lotIds[i] ?? `LOT-${String(i + 1).padStart(4, '0')}`,
      status,
      receivedSubmissions: submissions[i] ?? null,
      value,
      valueWithheld: value === null && lotValues.some((v) => v !== null && isPlaceholderValue(v)),
      frameworkMaximum: meaningful(frameworkMax[i] ?? null),
      currency,
      winners,
    };
  });
}

function earliestDate(value: unknown): string | null {
  const dates = (Array.isArray(value) ? value : [value])
    .map((v) => stripTimezoneToIsoDate(v))
    .filter((d): d is string => d !== null)
    .sort();
  return dates[0] ?? null;
}

function resolveXmlUrl(links: unknown, noticeId: string): string {
  if (isRecord(links) && isRecord(links.xml)) {
    const url = extractFirstString(links.xml.MUL ?? links.xml.mul);
    if (url) {
      return url;
    }
  }
  return `https://ted.europa.eu/en/notice/${noticeId}/xml`;
}

/** Recomputes the notice-level value fields from its lots (used after XML enrichment too). */
export function summarizeAwardValues(
  notice: Pick<AwardNotice, 'lots'>,
  noticeTotal: number | null,
  placeholderSeen: boolean,
): Pick<AwardNotice, 'totalValue' | 'valueWithheld' | 'awardedLotCount'> {
  const totalValue = meaningful(noticeTotal) ?? sumMeaningful(notice.lots.map((l) => l.value));
  const lotsWithheld = notice.lots.some((l) => l.valueWithheld);
  return {
    totalValue,
    valueWithheld: totalValue === null && (placeholderSeen || lotsWithheld),
    awardedLotCount: notice.lots.filter((l) => l.status === 'awarded').length,
  };
}

/**
 * Parses one TED Search API v3 contract award notice into an AwardNotice (lot detail from the
 * flat search fields only), or null when malformed.
 */
export function parseAwardNotice(raw: unknown): AwardNotice | null {
  if (!isRecord(raw)) {
    return null;
  }
  const noticeId = extractFirstString(raw['publication-number']);
  if (!noticeId) {
    return null;
  }

  const currency =
    (
      extractFirstString(raw['tender-value-cur']) ??
      extractFirstString(raw['result-value-cur-notice'])
    )?.toUpperCase() ?? null;
  const winnersFlat = buildWinnersFlat(raw);
  const lots = buildLots(raw, winnersFlat, currency);

  const noticeTotal = parseAmount(extractFirstString(raw['result-value-notice']));
  const placeholderSeen =
    (noticeTotal !== null && isPlaceholderValue(noticeTotal)) ||
    strings(raw['tender-value'])
      .map(parseAmount)
      .some((v) => v !== null && isPlaceholderValue(v));

  const frameworkMaximum =
    meaningful(parseAmount(extractFirstString(raw['result-framework-maximum-value-notice']))) ??
    meaningful(parseAmount(extractFirstString(raw['framework-value-notice'])));

  const rawCountry = extractFirstString(raw['buyer-country']);

  return {
    noticeId,
    noticeType: extractFirstString(raw['notice-type']) ?? 'unknown',
    noticeUrl: resolveDocumentUrl(raw.links, noticeId),
    xmlUrl: resolveXmlUrl(raw.links, noticeId),
    title: pickPreferredText(raw['notice-title']) ?? `Untitled award notice (${noticeId})`,
    buyerName: pickPreferredText(raw['buyer-name']) ?? 'Unknown buyer',
    buyerCountry: normalizeCountry(rawCountry) ?? 'EU',
    buyerNationalIds: dedupe(strings(raw['buyer-identifier'])),
    cpvCodes: parseCpvCodes(raw['classification-cpv']),
    publicationDate: stripTimezoneToIsoDate(raw['publication-date']) ?? '1970-01-01',
    awardDecisionDate: earliestDate(raw['winner-decision-date']),
    procedureType: extractFirstString(raw['procedure-type']),
    procedureId: extractFirstString(raw['procedure-identifier']),
    internalReference: extractFirstString(raw['internal-identifier-proc']),
    previousNoticeRefs: dedupe(strings(raw['previous-notice-id-proc'])),
    isFrameworkAgreement: strings(raw['framework-agreement-lot']).some((v) => v !== 'none'),
    currency,
    frameworkMaximum,
    ...summarizeAwardValues({ lots }, noticeTotal, placeholderSeen),
    lots,
    winnersFlat,
    contractNoticeId: null,
    contractNoticeUrl: null,
    contractNoticeMethod: null,
    lotDetailSource: 'search',
    lotDetailError: null,
  };
}

/** Parses a TED Search API v3 response of award notices. */
export function parseAwardSearchResponse(raw: unknown): {
  notices: AwardNotice[];
  totalCount: number;
  iterationNextToken: string | null;
} {
  if (!isRecord(raw)) {
    return { notices: [], totalCount: 0, iterationNextToken: null };
  }
  const notices = (Array.isArray(raw.notices) ? raw.notices : [])
    .map(parseAwardNotice)
    .filter((n): n is AwardNotice => n !== null);
  const totalCount =
    typeof raw.totalNoticeCount === 'number' && Number.isFinite(raw.totalNoticeCount)
      ? raw.totalNoticeCount
      : notices.length;
  const token =
    typeof raw.iterationNextToken === 'string' && raw.iterationNextToken.length > 0
      ? raw.iterationNextToken
      : null;
  return { notices, totalCount, iterationNextToken: token };
}
