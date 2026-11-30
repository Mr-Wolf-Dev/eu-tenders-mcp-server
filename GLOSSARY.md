# Domain Glossary

> Pure domain vocabulary for **EU Public Tenders & Grants Monitor**.

- **TED Europa (Tenders Electronic Daily):** The official online supplement to the Official Journal of the European Union for public procurement notices.
- **Notice:** A published procurement announcement identified by a unique publication number (e.g. `48025-2024`).
- **CPV (Common Procurement Vocabulary):** Standardized 2-to-8 digit classification code used across EU public procurement to categorize goods, works, and services (e.g. `72000000` for IT services).
- **Contracting Authority / Buyer:** The public-sector body or entity publishing a tender notice or grant call.
- **NormalizedTender:** The canonical representation of a tender notice containing identifier, title, buyer name, ISO-2 country code, deduplicated CPV codes, optional estimated value and currency, publication date, optional submission deadline, and canonical document URL.
- **Filter Criteria:** The normalized search parameters specifying target ISO-2 countries, CPV prefixes, optional minimum and maximum budget, optional maximum submission deadline, and maximum item count.
- **Submission Deadline:** The latest calendar date (`YYYY-MM-DD`) among all lots of a notice by which economic operators may submit bids.
- **Pay-Per-Event (PPE):** Monetization model charging per discrete business outcome (such as extracting a tender or executing an MCP query) rather than raw compute duration.
- **Standby Mode:** Always-ready HTTP server mode serving Model Context Protocol (MCP) tool calls on demand.
- **Test Seam:** A pre-agreed public boundary where behavioral tests observe module outputs without coupling to internal implementation details.
- **Contract Award Notice (CAN):** A notice announcing the result of a procedure (eForms types `can-standard`, `can-social`, `can-desg`). Represented as one **AwardNotice** record per notice, with a `lots[]` breakdown.
- **Lot Result:** The outcome of one lot of an award notice: `awarded` (`selec-w`), `no-award` (`clos-nw`), `open` (`open-nw`) or `unknown`, with winners, received submissions, value and framework maximum.
- **Winner:** An economic operator that won at least one lot, identified by `country` + `nationalId` (the name is not a reliable key: Italian notices sometimes describe a whole consortium in it).
- **Withheld Value:** A placeholder amount (`-1`, `0`, `0.01`, `1`) published instead of the real one; emitted as `null` with `valueWithheld: true`.
- **Framework Maximum:** The maximum value of a framework agreement (BT-709), kept apart from the awarded value.
- **Contract Notice Link:** The original call for tenders of an award, found by procedure identifier, previous-notice reference or buyer internal reference (with matching buyer ID); the method is recorded in `contractNoticeMethod`.
- **Legacy Notice:** A notice published before eForms (before about March 2024) without structured winner data; out of scope for award extraction.
