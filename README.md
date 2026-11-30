# EU TED Tenders Scraper & Alerts — Public Procurement + MCP

[![Mr-Wolf-Dev/eu-tenders-mcp-server MCP server](https://glama.ai/mcp/servers/Mr-Wolf-Dev/eu-tenders-mcp-server/badges/score.svg)](https://glama.ai/mcp/servers/Mr-Wolf-Dev/eu-tenders-mcp-server)

Extract, filter, and normalize **active European public procurement notices** and **EU public tenders** directly from **TED Europa** (Tenders Electronic Daily) — available both as a fast **HTTP-only Apify Actor** and as a **Standby MCP Server** for AI agents.

Switch `noticeKind` to `"award"` to get **contract award notices**: who won (with national company ID), against how many offers, at what value, lot by lot, linked back to the original call for tenders.

Designed for **Pay-Per-Event (PPE)** cost efficiency with **zero headless browsers** (runs smoothly on **256 MB RAM**).

---

## Why Use This TED Europa Scraper & MCP Server?

- **HTTP-Only Speed & Low Cost:** Queries TED Europa API v3 directly with automatic retries (`429`/`5xx`) and pagination — no Playwright or Puppeteer overhead.
- **Lot-Level Budget Aggregation:** Automatically falls back to summing `estimated-value-lot` and reading `estimated-value-cur-lot` when global `estimated-value-glo` is omitted, recovering budgets that naive scrapers miss.
- **Clean Canonical Normalization:**
  - Prefers English titles/buyer names when available, falling back cleanly to local EU languages.
  - Normalizes ISO 3166-1 alpha-2 and alpha-3 country codes (`IT` / `ITA`, `DE` / `DEU`, `FR` / `FRA`, etc.).
  - Deduplicates CPV codes and `tenderId`s, and selects the latest valid submission deadline across all lots.
- **Active-First Sorting & Period Windows:** Automatically sorts newest-first (`publication-date DESC`) and filters by both publication window (`publishedFrom` / `publishedTo`) and submission deadline window (`minDeadline` / `maxDeadline`).
- **Dual Mode (Batch + Standby MCP):** Export structured JSON/CSV datasets for **n8n** and **Make**, or connect **Claude Desktop** and **Cursor** directly to the live Streamable HTTP MCP endpoint.

---

## Popular Use Cases

- **B2G Lead Generation:** Daily automated alerts for new IT, construction, healthcare, or energy tenders above a target budget.
- **Bid Consultants & Procurement Agencies:** Track regional and national EU procurement opportunities across 30+ European countries.
- **AI Procurement Assistants:** Let Claude or Cursor search live EU tenders and inspect notice details on demand via MCP.
- **Competitive Intelligence on Awards:** See which companies win in your sector and country, how many offers they beat and at what value, and follow each award back to its call for tenders.

---

## Input Examples (Copy-Paste)

### 1. Active Italian IT & Software Tenders
```json
{
  "countries": ["IT"],
  "cpvCodes": ["72000000"],
  "minBudget": 50000,
  "maxItems": 25
}
```

### 2. Recent EU Tenders by Publication & Deadline Window
```json
{
  "countries": ["IT", "DE", "FR"],
  "publishedFrom": "2026-11-01",
  "minDeadline": "2026-12-01",
  "maxItems": 50
}
```

### 3. DACH & Benelux Construction / Engineering Tenders
```json
{
  "countries": ["DE", "AT", "CH", "NL", "BE"],
  "cpvCodes": ["45", "71"],
  "minBudget": 250000,
  "maxItems": 50
}
```

---

## Contract Award Notices (who won)

Set `noticeKind` to `"award"` to read **contract award notices** (eForms `can-standard`, `can-social`, `can-desg`) instead of calls for tenders. Each item is **one notice**, with the per-lot breakdown in `lots[]`.

```json
{
  "noticeKind": "award",
  "countries": ["IT", "FR", "ES"],
  "cpvCodes": ["33"],
  "publishedFrom": "2026-11-01",
  "maxItems": 100
}
```

What you get for each award notice:

- **Winners with national company ID** (`nationalId`: VAT, registry or KvK number as published), country and size, in `winnersFlat` and per lot in `lots[].winners`.
- **Number of offers received** per lot (`receivedSubmissions`).
- **Values per lot and per winner**, with the **framework agreement maximum** as a separate field (`frameworkMaximum`), and the currency code as published (no conversion: RON, PLN, CZK, SEK... stay as they are).
- **Withheld values flagged, never invented:** placeholders such as `-1`, `0`, `0.01` or `1` become `null` with `valueWithheld: true`.
- **Link to the original contract notice** (`contractNoticeId`, `contractNoticeUrl`) and how it was found (`contractNoticeMethod`: `procedure-id`, `previous-notice` or `internal-ref`).
- **Lot detail from the notice XML** for multi-lot notices (`lotDetail: true`, default): the search API returns flat arrays that are not aligned lot by lot, so the Actor downloads the eForms XML only when the notice has more than one lot. `lotDetailSource` says which source was used.

Example (real notice, trimmed to the first lot):

```json
{
  "noticeId": "826665-2026",
  "noticeType": "can-standard",
  "title": "Italy – Endoscopy, endosurgery devices – STRUMENTAZIONE FLESSIBILE PER ENDOSCOPIA",
  "buyerName": "ESTAR - Ente di Supporto Tecnico Amministrativo Regionale",
  "buyerCountry": "IT",
  "publicationDate": "2026-11-27",
  "awardDecisionDate": "2026-10-15",
  "procedureType": "open",
  "isFrameworkAgreement": true,
  "currency": "EUR",
  "totalValue": 46784057.36,
  "frameworkMaximum": 65226531.25,
  "valueWithheld": false,
  "awardedLotCount": 4,
  "lots": [
    {
      "lotId": "LOT-0001",
      "status": "awarded",
      "receivedSubmissions": 3,
      "value": 18434621.27,
      "valueWithheld": false,
      "frameworkMaximum": 25355743.75,
      "currency": "EUR",
      "winners": [
        { "name": "OLYMPUS ITALIA S.R.L.", "country": "IT", "nationalId": "10994940152", "size": "large", "tenderValue": 10753136.27 },
        { "name": "PENTAX Italia S.r.l.con Unico Socio", "country": "IT", "nationalId": "11159150157", "size": "sme", "tenderValue": 7681485 }
      ]
    }
  ],
  "winnersFlat": [
    { "name": "FUJIFILM HEALTHCARE ITALIA S.P.A.", "country": "IT", "nationalId": "09435590154", "size": "large" },
    { "name": "OLYMPUS ITALIA S.R.L.", "country": "IT", "nationalId": "10994940152", "size": "large" },
    { "name": "PENTAX Italia S.r.l.con Unico Socio", "country": "IT", "nationalId": "11159150157", "size": "sme" }
  ],
  "contractNoticeId": "325274-2025",
  "contractNoticeUrl": "https://ted.europa.eu/en/notice/-/detail/325274-2025",
  "contractNoticeMethod": "procedure-id",
  "lotDetailSource": "xml",
  "lotDetailError": null,
  "noticeUrl": "https://ted.europa.eu/en/notice/-/detail/826665-2026"
}
```

The **Awards Overview** table view shows one row per notice with winners, awarded lots, value, currency and the contract-notice link.

### Coverage by country

Measured on 221 awarded eForms notices (October–November 2026, 5 CPV divisions per country). "Complete" = winner name + meaningful value + link to the contract notice. The winner name, country and national ID are present in **100%** of awarded notices in every country.

| Country | Value published | Link to contract notice | Complete |
| --- | --- | --- | --- |
| Belgium | 100% | 91% | 91% |
| Czechia | 100% | 92% | 92% |
| Germany | 55% | 86% | ~50% |
| Spain | 100% | 87% | 87% |
| France | 100% | 75% | 75% |
| Italy | 100% | 46% | ~46% |
| Netherlands | 84% | 79% | ~68% |
| Poland | 100% | 95% | 95% |
| Romania | 100% | 88% | 88% |
| Sweden | 95% | 91% | 86% |
| **All** | **94%** | **83%** | **78%** |

Germany is low because many buyers withhold the value (`valueWithheld: true`); Italy because many Italian eSenders regenerate the procedure ID in the award notice, so the link is found only through the buyer's internal reference. Negotiated procedures without prior publication (`neg-wo-call`) have no contract notice by definition.

---

## Common CPV Codes Reference

| CPV Prefix | Sector |
| --- | --- |
| `72000000` | IT services: consulting, software development, Internet & support |
| `45000000` | Construction work |
| `71000000` | Architectural, construction, engineering & inspection services |
| `33000000` | Medical equipments, pharmaceuticals & personal care products |
| `79000000` | Business services: law, marketing, consulting, recruitment, printing |
| `09000000` | Petroleum products, fuel, electricity & other sources of energy |

---

## Input Parameters

| Field | Type | Description | Default |
| --- | --- | --- | --- |
| `noticeKind` | `string` | `"competition"` (calls for tenders) or `"award"` (contract award notices). | `"competition"` |
| `countries` | `string[]` | ISO 3166-1 alpha-2 or alpha-3 country codes (e.g. `["IT", "DE", "FRA"]`): the 27 EU member states plus `CH`, `GB`, `IS`, `NO`. Pass `[]` for all countries. | `["IT", "DE", "FR"]` |
| `cpvCodes` | `string[]` | CPV codes or prefixes (2–8 digits, e.g. `["72000000"]`). Short prefixes are zero-padded to 8 digits (`"72"` = `72000000`) and match the whole subtree. | `[]` |
| `minBudget` | `integer` | Minimum contract value: estimated value for tenders, awarded value (notice total or winning tender) for awards. | — |
| `maxBudget` | `integer` | Maximum contract value, same rule as `minBudget`. | — |
| `publishedFrom` | `string` | Minimum publication date (`YYYY-MM-DD`). | — |
| `publishedTo` | `string` | Maximum publication date (`YYYY-MM-DD`). | — |
| `minDeadline` | `string` | Minimum submission deadline (`YYYY-MM-DD`). Ignored for awards. | — |
| `maxDeadline` | `string` | Maximum submission deadline (`YYYY-MM-DD`). Ignored for awards. | — |
| `maxItems` | `integer` | Maximum number of notices to return (`1`–`1000`). | `50` |
| `lotDetail` | `boolean` | Awards only: download the notice XML of multi-lot notices to map winners and values to each lot. | `true` |
| `resolveContractNotice` | `boolean` | Awards only: link each award to its original contract notice. | `true` |

---

## Output Example (`NormalizedTender`)

```json
{
  "tenderId": "812690-2026",
  "title": "Italy – Enteral feeds – APPALTO FORNITURA DI DIETETICI E NUTRIENTI...",
  "buyerName": "Azienda Sanitaria Territoriale di Ancona",
  "country": "IT",
  "cpvCodes": ["33692300"],
  "estimatedValue": 9149003.12,
  "currency": "EUR",
  "publicationDate": "2026-11-23",
  "submissionDeadline": "2026-12-28",
  "documentUrl": "https://ted.europa.eu/en/notice/-/detail/812690-2026"
}
```

| Field | Type | Description |
| --- | --- | --- |
| `tenderId` | string | TED publication number (e.g. `812690-2026`). |
| `title` | string | Notice title (English when TED provides it, otherwise the original language). |
| `buyerName` | string | Contracting authority. |
| `country` | string | Buyer country, ISO 3166-1 alpha-2. |
| `cpvCodes` | string[] | 8-digit CPV classification codes. |
| `estimatedValue` | number \| null | Global estimated value, or the sum of lot values when no global value is published. |
| `currency` | string \| null | ISO 4217 currency of `estimatedValue`. |
| `publicationDate` | string | Publication date (`YYYY-MM-DD`). |
| `submissionDeadline` | string \| null | Latest submission deadline across lots (`YYYY-MM-DD`). |
| `documentUrl` | string | Notice page on ted.europa.eu (English version when available). |

The **Tenders Overview** table view in the Console shows these columns; the full items are available as JSON, CSV or Excel via the dataset API.

---

## Standby MCP Server for AI Agents

Connect **Cursor**, **Claude Desktop**, or any Streamable HTTP MCP client to:

```text
https://mr-wolf-1--eu-tenders-mcp-server.apify.actor/mcp
```

### Cursor (`.cursor/mcp.json`)
```json
{
  "mcpServers": {
    "eu-tenders": {
      "url": "https://mr-wolf-1--eu-tenders-mcp-server.apify.actor/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_APIFY_TOKEN"
      }
    }
  }
}
```

### Claude Desktop (`claude_desktop_config.json`)
```json
{
  "mcpServers": {
    "eu-tenders": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://mr-wolf-1--eu-tenders-mcp-server.apify.actor/mcp",
        "--header",
        "Authorization:Bearer YOUR_APIFY_TOKEN"
      ]
    }
  }
}
```

### Exposed MCP Tools
- `search_eu_tenders(cpv, country, minBudget, publishedFrom, publishedTo, minDeadline, maxDeadline, maxItems)`
- `get_tender_details(tenderId)`
- `search_awards(country, cpv, minValue, publishedFrom, publishedTo, resolveContractNotice, limit)` — contract award notices, `limit` up to 25. Fast by design: no XML download, so `lots[].winners` is filled only when the mapping is unambiguous (single lot or single winner); `winnersFlat` is always there. `resolveContractNotice` defaults to `false` here.

See [`docs/integrations/mcp-clients.md`](./docs/integrations/mcp-clients.md) for full details.

---

## Automation Integrations (n8n & Make)

- **n8n workflow template:** [`docs/integrations/n8n-workflow.json`](./docs/integrations/n8n-workflow.json)
- **Make.com scenario blueprint:** [`docs/integrations/make-scenario.json`](./docs/integrations/make-scenario.json)

---

## Pricing

Pay-Per-Event (PPE): you pay only for what the Actor delivers. Prices in USD, as currently set in the Apify Console:

| Event | When it is charged | Free plan | Bronze | Silver | Gold / Platinum / Diamond |
| --- | --- | --- | --- | --- | --- |
| `tender-extracted` | Once per normalized tender pushed to the dataset (batch mode) | $0.003 | $0.0027 | $0.0024 | $0.0021 |
| `award-notice` | Once per award notice pushed to the dataset with at least one awarded lot and a named winner (batch mode, `noticeKind: "award"`). Notices without an award (`clos-nw`), legacy notices without winner data and notices whose lot detail could not be downloaded are pushed but **not charged** | $0.003 | $0.0027 | $0.0024 | $0.0021 |
| `mcp-query` | Once per MCP tool call (`search_eu_tenders`, `get_tender_details` or `search_awards`) in Standby mode | $0.005 | $0.0045 | $0.004 | $0.0035 |
| `apify-actor-start` | Once per run, per GB of memory (minimum 1) | $0.00005 | $0.00005 | $0.00005 | $0.00005 |

Higher Apify subscription tiers get the Store discounts shown above automatically. Example: a daily alert run returning 50 tenders on the free plan costs about 50 x $0.003 + $0.00005 = **$0.15**. Tenders removed by your filters are never charged.

---

## Limitations

- **TED only.** The Actor reads notices published on TED Europa (above-threshold EU procurement); national or regional portals and below-threshold tenders that are not sent to TED are not covered.
- **Supported countries:** the 27 EU member states plus Switzerland, the United Kingdom, Iceland and Norway. Any other code is rejected with an error.
- **Active notices by default.** Without `publishedFrom`/`publishedTo` the search covers only active notices; with a publication window it also returns closed ones.
- **Budget filters drop notices without an estimated value**, and deadline filters drop notices without a submission deadline.
- **Summary fields only (calls for tenders).** Each item has the 10 fields above; full notice text, lots breakdown, documents and contact details stay on the TED notice page (`documentUrl`).
- **`maxItems` is capped at 1,000** per run.
- **Award notices: eForms only.** Notices published before about March 2024 are legacy (pre-eForms) and carry no structured winner data: they come back without winners and are not charged. Start `publishedFrom` at `2024-03-01` or later. Contract modifications (`can-modif`) and voluntary ex-ante notices (`veat`) are not included.
- **Award notices: Italy link gaps.** Many Italian award notices use a new procedure ID, so the contract-notice link is found for about half of them (through the buyer internal reference with a matching buyer ID).
- **Award notices: German withheld values.** About half of German buyers publish a placeholder instead of the value: `totalValue` is `null` and `valueWithheld` is `true`.
- **Award notices: flattened search fields.** Without the XML (`lotDetail: false`, the MCP tool, or a failed download flagged in `lotDetailError`) TED's search fields are not aligned per lot: `winnersFlat` lists every winner, but per-lot winners and values are filled only when the mapping is unambiguous.
- **No currency conversion and EUR budget filters.** Values keep the currency of the notice; `minBudget`/`maxBudget` compare the raw amount whatever the currency. Winner countries outside the 31 supported countries keep TED's ISO-3 code (e.g. `SMR`).

---

## Frequently Asked Questions (FAQ)

**How is `estimatedValue` calculated when a tender has multiple lots?**
If TED provides a global `estimated-value-glo`, it is used directly. Otherwise, the Actor automatically sums all lot-level `estimated-value-lot` values and resolves the currency from `estimated-value-cur-lot`.

**Does this Actor require proxies or a headless browser?**
No. It queries TED Europa's official v3 HTTP API directly, keeping memory usage around 256 MB and execution times to a few seconds.

**Can I search historical (closed) tenders as well as active ones?**
Yes. By default, searches target `ACTIVE` notices sorted newest-first. When you pass `publishedFrom` or `publishedTo`, the Actor automatically queries `ALL` notices within your publication window, and `get_tender_details` always searches `ALL` notices by `tenderId`.

**How do I filter by broad sector instead of an exact 8-digit CPV code?**
Pass a 2-to-4 digit CPV prefix such as `["72"]` (IT services) or `["45"]` (construction). The prefix is zero-padded to 8 digits (`"72"` becomes `72000000`) and, like TED, matches the whole CPV hierarchy: `72000000` includes every `72xxxxxx` code, `72200000` includes `722xxxxx`, and so on.

---

## Local Development

```bash
npm run typecheck && npm run lint && npm test && npm run build
apify run --purge
```


---

## Related Actors by mr.wolf

- **[SAM.gov US Federal Contract Opportunities + MCP](https://apify.com/mr.wolf/us-sam-tenders-mcp-server)** — Keyless US federal contract opportunities, NAICS codes, and contracting officer contacts.
- **[ATS Jobs API: Greenhouse, Lever, Ashby, Workable ($4/1K jobs)](https://apify.com/mr.wolf/ats-jobs-mcp-server)** — Extract live tech jobs, salaries, and B2B hiring signals.
- **[Email Provider Detector (Google Workspace vs Microsoft 365)](https://apify.com/mr.wolf/domain-intel-mcp-server)** — Detect tech stack, DNS/MX/SPF/DMARC readiness, and company contacts.

---

## Quick REST API Call

```bash
curl -X POST "https://api.apify.com/v2/acts/mr.wolf~eu-tenders-mcp-server/run-sync-get-dataset-items?token=YOUR_APIFY_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Related HTTP-Only MCP Actors by mr.wolf

All Actors run HTTP-only (< 512 MB RAM, zero headless browsers) with Pay-Per-Event pricing and Streamable HTTP Standby MCP endpoints:

| Actor | Use Case | Apify Store | Source |
| --- | --- | --- | --- |
| **Shopify Store Intel, Apps & Catalog** | Themes, 28+ apps & pixels, BNPL payments, /products.json | [Apify Store](https://apify.com/mr.wolf/shopify-store-intel-mcp-server) | [GitHub](https://github.com/Mr-Wolf-Dev/shopify-store-intel-mcp-server) |
| **EU VAT Validator (VIES) & GLEIF LEI Lookup** | GLEIF LEI parent trees, EU VIES VAT, French SIRENE | [Apify Store](https://apify.com/mr.wolf/global-kyb-entity-mcp-server) | [GitHub](https://github.com/Mr-Wolf-Dev/global-kyb-entity-mcp-server) |
| **FDA Recalls, 510(k) & Clinical Trials** | openFDA recalls, 510(k) clearances, ClinicalTrials.gov v2 | [Apify Store](https://apify.com/mr.wolf/pharma-regulatory-mcp-server) | [GitHub](https://github.com/Mr-Wolf-Dev/pharma-regulatory-mcp-server) |
| **SEC EDGAR Filings & XBRL Financials** | 10-K, 10-Q, 8-K, Form 4 & US-GAAP XBRL metrics | [Apify Store](https://apify.com/mr.wolf/sec-edgar-mcp-server) | [GitHub](https://github.com/Mr-Wolf-Dev/sec-edgar-mcp-server) |
| **Tech & Startup Jobs (4 ATS APIs)** | Greenhouse, Lever, Ashby, SmartRecruiters + hiring signals | [Apify Store](https://apify.com/mr.wolf/ats-jobs-mcp-server) | [GitHub](https://github.com/Mr-Wolf-Dev/ats-jobs-mcp-server) |
| **B2B Domain Intel & Email Verifier** | DNS/MX/SPF/DMARC deliverability, tech stack & contacts | [Apify Store](https://apify.com/mr.wolf/domain-intel-mcp-server) | [GitHub](https://github.com/Mr-Wolf-Dev/domain-intel-mcp-server) |
| **SAM.gov US Federal Contracts** | Keyless US federal RFPs, NAICS & contracting officers | [Apify Store](https://apify.com/mr.wolf/us-sam-tenders-mcp-server) | [GitHub](https://github.com/Mr-Wolf-Dev/us-sam-tenders-mcp-server) |
