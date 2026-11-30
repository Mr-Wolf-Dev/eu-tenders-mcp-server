import { load, type Cheerio, type CheerioAPI } from 'cheerio';
import {
  isPlaceholderValue,
  type AwardLot,
  type AwardNotice,
  type LotWinner,
} from './award-schema.js';
import { lotStatusFromCode, normalizeCountry, parseAmount } from './award-parser.js';

/** domhandler's AnyNode, derived from cheerio's own signature (domhandler is not a direct dependency). */
type XmlNode = Exclude<Parameters<typeof load>[0], string | Buffer | unknown[]>;
type XmlNodes = Cheerio<XmlNode>;

/** Escapes a namespaced tag (`efac:LotResult`) for a CSS selector. */
function tag(name: string): string {
  return name.replace(':', '\\:');
}

function text(node: XmlNodes): string | null {
  const value = node.first().text().trim();
  return value.length > 0 ? value : null;
}

function childText(parent: XmlNodes, ...path: string[]): string | null {
  let current = parent;
  for (const step of path) {
    current = current.children(tag(step));
  }
  return text(current);
}

interface Organization {
  name: string | null;
  country: string | null;
  nationalId: string | null;
  size: string | null;
}

interface LotTender {
  amount: number | null;
  currency: string | null;
  tenderingPartyId: string | null;
}

function parseOrganizations($: CheerioAPI): Map<string, Organization> {
  const orgs = new Map<string, Organization>();
  $(`${tag('efac:Organizations')} > ${tag('efac:Organization')} > ${tag('efac:Company')}`).each(
    (_, el) => {
      const company = $(el);
      const id = childText(company, 'cac:PartyIdentification', 'cbc:ID');
      if (!id) {
        return;
      }
      orgs.set(id, {
        name: childText(company, 'cac:PartyName', 'cbc:Name'),
        country: normalizeCountry(
          childText(company, 'cac:PostalAddress', 'cac:Country', 'cbc:IdentificationCode'),
        ),
        nationalId: childText(company, 'cac:PartyLegalEntity', 'cbc:CompanyID'),
        size: childText(company, 'efbc:CompanySizeCode'),
      });
    },
  );
  return orgs;
}

/**
 * Parses the lot results of an eForms contract award notice XML (pure: input is the XML string).
 * Returns null when the document has no `efac:NoticeResult` (legacy TED schema or broken XML).
 */
export function parseEformsAwardXml(xml: string): AwardLot[] | null {
  const $ = load(xml, { xml: true });
  const noticeResult = $(tag('efac:NoticeResult')).first();
  if (noticeResult.length === 0) {
    return null;
  }

  const orgs = parseOrganizations($);

  const partyTenderers = new Map<string, string[]>();
  noticeResult.children(tag('efac:TenderingParty')).each((_, el) => {
    const party = $(el);
    const id = childText(party, 'cbc:ID');
    if (id) {
      const tenderers = party
        .children(tag('efac:Tenderer'))
        .map((__, t) => childText($(t), 'cbc:ID'))
        .get()
        .filter((v): v is string => typeof v === 'string');
      partyTenderers.set(id, tenderers);
    }
  });

  const tenders = new Map<string, LotTender>();
  noticeResult.children(tag('efac:LotTender')).each((_, el) => {
    const lotTender = $(el);
    const id = childText(lotTender, 'cbc:ID');
    if (!id) {
      return;
    }
    const payable = lotTender
      .children(tag('cac:LegalMonetaryTotal'))
      .children(tag('cbc:PayableAmount'))
      .first();
    tenders.set(id, {
      amount: parseAmount(text(payable)),
      currency: payable.attr('currencyID')?.trim().toUpperCase() ?? null,
      tenderingPartyId: childText(lotTender, 'efac:TenderingParty', 'cbc:ID'),
    });
  });

  const lots: AwardLot[] = [];
  noticeResult.children(tag('efac:LotResult')).each((index, el) => {
    const lotResult = $(el);
    const status = lotStatusFromCode(childText(lotResult, 'cbc:TenderResultCode'));

    const stats = new Map<string, number | null>();
    lotResult.children(tag('efac:ReceivedSubmissionsStatistics')).each((__, st) => {
      const code = childText($(st), 'efbc:StatisticsCode');
      if (code) {
        stats.set(code, parseAmount(childText($(st), 'efbc:StatisticsNumeric')));
      }
    });

    const winners: LotWinner[] = [];
    const seenOrgs = new Set<string>();
    let currency: string | null = null;
    const amounts: number[] = [];
    lotResult.children(tag('efac:LotTender')).each((__, ref) => {
      const tender = tenders.get(childText($(ref), 'cbc:ID') ?? '');
      if (!tender) {
        return;
      }
      currency = currency ?? tender.currency;
      if (tender.amount !== null) {
        amounts.push(tender.amount);
      }
      const tenderValue =
        tender.amount !== null && !isPlaceholderValue(tender.amount) ? tender.amount : null;
      for (const orgId of partyTenderers.get(tender.tenderingPartyId ?? '') ?? []) {
        if (seenOrgs.has(orgId)) {
          continue;
        }
        seenOrgs.add(orgId);
        const org = orgs.get(orgId);
        winners.push({
          name: org?.name ?? null,
          country: org?.country ?? null,
          nationalId: org?.nationalId ?? null,
          size: org?.size ?? null,
          tenderValue,
        });
      }
    });

    const kept = amounts.filter((a) => !isPlaceholderValue(a));
    const value = kept.length > 0 ? Math.round(kept.reduce((a, b) => a + b, 0) * 100) / 100 : null;
    const frameworkMax = parseAmount(
      childText(lotResult, 'efac:FrameworkAgreementValues', 'cbc:MaximumValueAmount'),
    );

    lots.push({
      lotId:
        childText(lotResult, 'efac:TenderLot', 'cbc:ID') ??
        `LOT-${String(index + 1).padStart(4, '0')}`,
      status,
      receivedSubmissions: stats.get('tenders') ?? stats.get('t-esubm') ?? null,
      value,
      valueWithheld: value === null && amounts.length > 0,
      frameworkMaximum:
        frameworkMax !== null && !isPlaceholderValue(frameworkMax) ? frameworkMax : null,
      currency,
      winners,
    });
  });

  return lots;
}

/** Replaces the search-flat lots of a notice with the XML lot detail and recomputes totals. */
export function applyXmlLotDetail(notice: AwardNotice, lots: AwardLot[]): AwardNotice {
  const lotSum = lots.reduce<number | null>(
    (acc, lot) => (lot.value === null ? acc : (acc ?? 0) + lot.value),
    null,
  );
  const totalValue = notice.totalValue ?? (lotSum === null ? null : Math.round(lotSum * 100) / 100);
  return {
    ...notice,
    lots,
    totalValue,
    valueWithheld:
      totalValue === null && (notice.valueWithheld || lots.some((l) => l.valueWithheld)),
    awardedLotCount: lots.filter((l) => l.status === 'awarded').length,
    currency: notice.currency ?? lots.find((l) => l.currency !== null)?.currency ?? null,
    lotDetailSource: 'xml',
    lotDetailError: null,
  };
}
