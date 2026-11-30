import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import fixture from '../fixtures/ted-awards-search-response.json' with { type: 'json' };
import { parseAwardNotice } from '../../src/domain/award-parser.js';
import {
  applyXmlLotDetail,
  parseEformsAwardXml,
} from '../../src/domain/eforms-award-xml-parser.js';

function xml(id: string): string {
  return readFileSync(new URL(`../fixtures/xml/${id}.xml`, import.meta.url), 'utf8');
}

function searchNotice(id: string) {
  const parsed = parseAwardNotice(fixture.notices.find((n) => n['publication-number'] === id));
  if (!parsed) {
    throw new Error(`fixture ${id} did not parse`);
  }
  return parsed;
}

describe('parseEformsAwardXml (UBL eForms ContractAwardNotice)', () => {
  it('joins LotResult -> LotTender -> TenderingParty -> Organization for multi-winner framework lots', () => {
    const lots = parseEformsAwardXml(xml('826665-2026'));

    expect(lots).not.toBeNull();
    expect(lots).toHaveLength(4);
    expect(lots?.[0]).toEqual({
      lotId: 'LOT-0001',
      status: 'awarded',
      receivedSubmissions: 3,
      value: 18434621.27,
      valueWithheld: false,
      frameworkMaximum: 25355743.75,
      currency: 'EUR',
      winners: [
        {
          name: 'OLYMPUS ITALIA S.R.L.',
          country: 'IT',
          nationalId: '10994940152',
          size: 'large',
          tenderValue: 10753136.27,
        },
        {
          name: 'PENTAX Italia S.r.l.con Unico Socio',
          country: 'IT',
          nationalId: '11159150157',
          size: 'sme',
          tenderValue: 7681485,
        },
      ],
    });
    expect(lots?.[1]?.winners.map((w) => w.nationalId)).toEqual([
      '10994940152',
      '11159150157',
      '09435590154',
    ]);
  });

  it('keeps open-nw lots without winners next to the awarded lot', () => {
    const lots = parseEformsAwardXml(xml('818421-2026'));

    expect(lots).toEqual([
      {
        lotId: 'LOT-0002',
        status: 'awarded',
        receivedSubmissions: 3,
        value: 374750,
        valueWithheld: false,
        frameworkMaximum: 3000000,
        currency: 'EUR',
        winners: [
          {
            name: 'nv Ghent Dredging',
            country: 'BE',
            nationalId: '0415953915',
            size: 'large',
            tenderValue: 374750,
          },
        ],
      },
      {
        lotId: 'LOT-0001',
        status: 'open',
        receivedSubmissions: null,
        value: null,
        valueWithheld: false,
        frameworkMaximum: null,
        currency: null,
        winners: [],
      },
    ]);
  });

  it('reads the currency from the tender amount (SEK)', () => {
    const lots = parseEformsAwardXml(xml('822313-2026'));

    expect(lots?.map((l) => [l.lotId, l.value, l.currency])).toEqual([
      ['LOT-0001', 900000, 'SEK'],
      ['LOT-0002', 900000, 'SEK'],
    ]);
  });

  it('returns null when the document has no NoticeResult (legacy or broken XML)', () => {
    expect(parseEformsAwardXml('<TED_EXPORT><CODED_DATA_SECTION/></TED_EXPORT>')).toBeNull();
    expect(parseEformsAwardXml('not xml at all')).toBeNull();
  });
});

describe('applyXmlLotDetail', () => {
  it('replaces search-flat lots with XML lots and keeps the published notice total', () => {
    const notice = searchNotice('826665-2026');
    const lots = parseEformsAwardXml(xml('826665-2026'));
    if (!lots) {
      throw new Error('xml did not parse');
    }

    const enriched = applyXmlLotDetail(notice, lots);

    expect(enriched.lotDetailSource).toBe('xml');
    expect(enriched.lotDetailError).toBeNull();
    expect(enriched.lots).toHaveLength(4);
    expect(enriched.lots.every((l) => l.winners.length >= 2)).toBe(true);
    expect(enriched.awardedLotCount).toBe(4);
    // no result-value-notice published: total = sum of the winning tenders across lots
    expect(enriched.totalValue).toBe(46784057.36);
    expect(enriched.winnersFlat).toEqual(notice.winnersFlat);
  });

  it('keeps result-value-notice as total when it is published', () => {
    const notice = searchNotice('822313-2026');
    const lots = parseEformsAwardXml(xml('822313-2026'));
    if (!lots) {
      throw new Error('xml did not parse');
    }

    const enriched = applyXmlLotDetail(notice, lots);

    expect(enriched.totalValue).toBe(900000);
    expect(enriched.lots[1]?.winners[0]?.name).toBe('Institutet för kvalitetsindikatorer Fenix AB');
  });
});
