# ADR 002: Contract Award Notices — One Record per Notice

- **Status:** Accepted
- **Date:** 2026-11-29

## Context

The gate report `docs/research/ted-awards-gate-2026-11-29.md` (repository root) showed that eForms contract award notices (CAN) expose winner name, country and national ID through the TED Search API in 100% of awarded notices, but the multi-value fields are **flat arrays per notice, not aligned per lot**: 26% of notices are multi-lot and 27% have more than one winner. The lot -> winner -> amount mapping is only available in the notice XML.

## Decision

1. **One dataset record per notice** with a `lots[]` array (owner decision), not one record per lot. `winnersFlat` is always filled from the search fields; `lots[].winners` comes from the XML (`lotDetailSource: "xml"`) or, without XML, only when the mapping is unambiguous (single lot or single distinct winner).
2. **XML only for multi-lot notices with an awarded lot**, parsed in a pure domain module (`eforms-award-xml-parser.ts`, `cheerio` in XML mode). A failed download never fails the run: the record keeps the search detail, `lotDetailError` is set and the record is not charged.
3. **Contract-notice link in three steps**: `procedure-identifier` (batched), `previous-notice-id-proc` in both formats (batched), `internal-identifier-proc` with a matching `buyer-identifier` (one query per notice). The method is recorded in `contractNoticeMethod`.
4. **Billing**: PPE event `award-notice`, charged per record only when the notice has an awarded lot, a named winner and no `lotDetailError`. Records are pushed and charged one at a time.
5. **Placeholder values** (`<= 1`) are emitted as `null` with `valueWithheld: true`; framework maximums stay in a separate field.
6. `noticeKind` defaults to `"competition"`, so existing runs are unchanged.

## Consequences

- **Positive:** Lean records for single-lot notices (74%), no XML cost for them; complete per-lot detail where it matters; no charge on degraded or empty records.
- **Negative / Trade-offs:** Consumers who want one row per lot must flatten `lots[]` themselves. The MCP tool `search_awards` skips the XML to stay fast, so its multi-lot results carry `winnersFlat` only. Legacy pre-eForms notices (before about March 2024) are out of scope.
