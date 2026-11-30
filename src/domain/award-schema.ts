import { z } from 'zod';

/**
 * Contract award notices (eForms CAN) — domain contracts.
 *
 * One record per notice, with the per-lot breakdown in `lots[]`
 * (decision recorded in docs/adr/002-award-notices-one-record-per-notice.md).
 */

/** TED notice types queried for `noticeKind: "award"` (legacy pre-eForms notices are out of scope). */
export const AWARD_NOTICE_TYPES = ['can-standard', 'can-social', 'can-desg'] as const;

/** First publication date with reliable eForms winner data (gate report 2026-11-29). */
export const EFORMS_AWARD_COVERAGE_START = '2024-03-01';

/** Values at or below this threshold are placeholders for "not published" (-1, 0, 0.01, 1). */
export const PLACEHOLDER_VALUE_MAX = 1;

export type LotStatus = 'awarded' | 'no-award' | 'open' | 'unknown';

export type ContractNoticeMethod = 'procedure-id' | 'previous-notice' | 'internal-ref';

export interface AwardWinner {
  name: string | null;
  /** ISO 3166-1 alpha-2 for the 31 supported countries, otherwise TED's alpha-3 code. */
  country: string | null;
  nationalId: string | null;
  size: string | null;
}

export interface LotWinner extends AwardWinner {
  /** Amount of this winner's tender (BT-720), null when unknown or withheld. */
  tenderValue: number | null;
}

export interface AwardLot {
  lotId: string;
  status: LotStatus;
  receivedSubmissions: number | null;
  value: number | null;
  valueWithheld: boolean;
  frameworkMaximum: number | null;
  currency: string | null;
  winners: LotWinner[];
}

export interface AwardNotice {
  noticeId: string;
  noticeType: string;
  noticeUrl: string;
  xmlUrl: string;
  title: string;
  buyerName: string;
  buyerCountry: string;
  buyerNationalIds: string[];
  cpvCodes: string[];
  publicationDate: string;
  awardDecisionDate: string | null;
  procedureType: string | null;
  procedureId: string | null;
  internalReference: string | null;
  previousNoticeRefs: string[];
  isFrameworkAgreement: boolean;
  currency: string | null;
  totalValue: number | null;
  frameworkMaximum: number | null;
  valueWithheld: boolean;
  awardedLotCount: number;
  lots: AwardLot[];
  winnersFlat: AwardWinner[];
  contractNoticeId: string | null;
  contractNoticeUrl: string | null;
  contractNoticeMethod: ContractNoticeMethod | null;
  lotDetailSource: 'xml' | 'search';
  lotDetailError: string | null;
}

export interface ContractNoticeLink {
  contractNoticeId: string;
  method: ContractNoticeMethod;
}

export const NoticeKindSchema = z.enum(['competition', 'award']);
export type NoticeKind = z.infer<typeof NoticeKindSchema>;

const RunOptionsSchema = z.object({
  noticeKind: NoticeKindSchema.default('competition'),
  lotDetail: z.boolean().default(true),
  resolveContractNotice: z.boolean().default(true),
});

export type RunOptions = z.infer<typeof RunOptionsSchema>;

/** Parses the run-level options that sit next to the filter criteria in the Actor input. */
export function parseRunOptions(raw: unknown): RunOptions {
  const source = typeof raw === 'object' && raw !== null ? raw : {};
  return RunOptionsSchema.parse(source);
}

/** True when the value is a placeholder for an unpublished amount. */
export function isPlaceholderValue(value: number): boolean {
  return value <= PLACEHOLDER_VALUE_MAX;
}

/** Call-for-competition notice types that can be the "original" notice of an award. */
export function isCallForCompetitionType(noticeType: string): boolean {
  return (
    noticeType.startsWith('cn-') ||
    noticeType.startsWith('pin-cfc') ||
    noticeType === 'qu-sy' ||
    noticeType === 'subco'
  );
}

/** Billing rule: charge only notices with an awarded lot, a named winner and complete lot detail. */
export function isChargeableAward(notice: AwardNotice): boolean {
  return (
    notice.lotDetailError === null &&
    notice.lots.some((lot) => lot.status === 'awarded') &&
    notice.winnersFlat.some((winner) => winner.name !== null && winner.name.length > 0)
  );
}

/** Warning for publication windows that reach into legacy pre-eForms notices, or null. */
export function legacyRangeWarning(publishedFrom?: string, publishedTo?: string): string | null {
  const reachesLegacy =
    (publishedFrom !== undefined && publishedFrom < EFORMS_AWARD_COVERAGE_START) ||
    (publishedTo !== undefined && publishedTo < EFORMS_AWARD_COVERAGE_START);
  if (!reachesLegacy) {
    return null;
  }
  return (
    `Award notices published before ${EFORMS_AWARD_COVERAGE_START} are mostly legacy (pre-eForms) ` +
    'notices without structured winner data: they are returned without winners and never charged.'
  );
}

export function contractNoticeUrl(noticeId: string): string {
  return `https://ted.europa.eu/en/notice/-/detail/${noticeId}`;
}

/** Attaches a resolved contract-notice link to an award record. */
export function applyContractNoticeLink(
  notice: AwardNotice,
  link: ContractNoticeLink | undefined,
): AwardNotice {
  if (!link) {
    return notice;
  }
  return {
    ...notice,
    contractNoticeId: link.contractNoticeId,
    contractNoticeUrl: contractNoticeUrl(link.contractNoticeId),
    contractNoticeMethod: link.method,
  };
}
