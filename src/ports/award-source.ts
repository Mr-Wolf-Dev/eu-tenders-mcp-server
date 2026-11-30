import type { AwardNotice, ContractNoticeLink } from '../domain/award-schema.js';
import type { FilterCriteria } from '../domain/tender-schema.js';

export interface AwardSource {
  /** Streams contract award notices page by page (lot detail from the search fields only). */
  searchAwards(criteria: FilterCriteria): AsyncIterable<AwardNotice[]>;
  /** Downloads the eForms XML of one notice. Throws on HTTP or network failure. */
  fetchNoticeXml(notice: Pick<AwardNotice, 'noticeId' | 'xmlUrl'>): Promise<string>;
  /**
   * Links awards to their original contract notice (procedure id, then previous-notice reference,
   * then internal reference + buyer id). Never throws for a failed lookup step: unresolved notices
   * are simply missing from the map.
   */
  resolveContractNotices(notices: readonly AwardNotice[]): Promise<Map<string, ContractNoticeLink>>;
}
