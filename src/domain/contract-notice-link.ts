/**
 * Pure helpers for linking a contract award notice to its original contract notice.
 */

const PUBLICATION_NUMBER = /^\d{1,8}-\d{4}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_WITH_VERSION =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(-\d{2})?$/i;

export type PreviousNoticeRef =
  { kind: 'publication-number'; value: string } | { kind: 'notice-identifier'; value: string };

export function isPublicationNumber(value: string): boolean {
  return PUBLICATION_NUMBER.test(value);
}

export function isUuid(value: string): boolean {
  return UUID.test(value);
}

/**
 * `previous-notice-id-proc` (OPP-090) comes in two formats: `NNNNNN-YYYY` (publication number)
 * or `<notice uuid>-NN` (notice identifier plus version suffix, which is dropped).
 */
export function classifyPreviousNoticeRef(ref: string): PreviousNoticeRef | null {
  const trimmed = ref.trim();
  if (isPublicationNumber(trimmed)) {
    return { kind: 'publication-number', value: trimmed };
  }
  const match = UUID_WITH_VERSION.exec(trimmed);
  if (match?.[1]) {
    return { kind: 'notice-identifier', value: match[1].toLowerCase() };
  }
  return null;
}

function publicationKey(id: string): [number, number] {
  const [num, year] = id.split('-');
  return [Number(year), Number(num)];
}

/** Earliest publication number (`NNNNNN-YYYY`) of a list, i.e. the original notice. */
export function pickEarliestNotice(ids: readonly string[]): string | null {
  const valid = ids.filter(isPublicationNumber);
  if (valid.length === 0) {
    return null;
  }
  return (
    [...valid].sort((a, b) => {
      const [ya, na] = publicationKey(a);
      const [yb, nb] = publicationKey(b);
      return ya - yb || na - nb;
    })[0] ?? null
  );
}

/** Strips characters that would break a quoted TED expert-query string. */
export function sanitizeQueryString(value: string): string {
  return value.replace(/["\\]/g, '').trim();
}
