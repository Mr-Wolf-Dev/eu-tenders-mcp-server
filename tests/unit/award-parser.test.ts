import { describe, expect, it } from 'vitest';
import fixture from '../fixtures/ted-awards-search-response.json' with { type: 'json' };
import { parseAwardNotice, parseAwardSearchResponse } from '../../src/domain/award-parser.js';

function rawNotice(id: string): unknown {
  const found = fixture.notices.find((n) => n['publication-number'] === id);
  if (!found) {
    throw new Error(`fixture ${id} missing`);
  }
  return found;
}

function award(id: string) {
  const parsed = parseAwardNotice(rawNotice(id));
  if (!parsed) {
    throw new Error(`fixture ${id} did not parse`);
  }
  return parsed;
}

describe('parseAwardNotice (TED search JSON, eForms CAN)', () => {
  it('normalizes a single-lot award with winner identity, offers and notice links', () => {
    const notice = award('824656-2026');

    expect(notice).toMatchObject({
      noticeId: '824656-2026',
      noticeType: 'can-standard',
      noticeUrl: 'https://ted.europa.eu/en/notice/-/detail/824656-2026',
      xmlUrl: 'https://ted.europa.eu/en/notice/824656-2026/xml',
      buyerName: 'Comune di Lamezia Terme',
      buyerCountry: 'IT',
      buyerNationalIds: ['00301390795'],
      cpvCodes: ['32322000'],
      publicationDate: '2026-11-27',
      awardDecisionDate: '2026-10-30',
      procedureType: 'open',
      procedureId: '53f0f63f-8c72-481f-a244-bfba64db01b5',
      internalReference: '1d8a0cad-2159-40b1-a5bb-85a23822829a@2188-G-74',
      previousNoticeRefs: ['648637-2026'],
      currency: 'EUR',
      totalValue: 794360.79,
      valueWithheld: false,
      isFrameworkAgreement: false,
      awardedLotCount: 1,
      contractNoticeId: null,
      contractNoticeMethod: null,
      lotDetailSource: 'search',
      lotDetailError: null,
    });
    expect(notice.winnersFlat).toEqual([
      { name: 'CONUS SRL', country: 'IT', nationalId: '01346311218', size: 'micro' },
    ]);
    expect(notice.lots).toEqual([
      {
        lotId: 'LOT-0001',
        status: 'awarded',
        // only the electronic-submissions statistic is published for this notice
        receivedSubmissions: 7,
        value: 794360.79,
        valueWithheld: false,
        frameworkMaximum: null,
        currency: 'EUR',
        winners: [
          {
            name: 'CONUS SRL',
            country: 'IT',
            nationalId: '01346311218',
            size: 'micro',
            tenderValue: 794360.79,
          },
        ],
      },
    ]);
  });

  it('treats placeholder values (-1) as withheld instead of real amounts (German buyers)', () => {
    const notice = award('825719-2026');

    expect(notice.totalValue).toBeNull();
    expect(notice.valueWithheld).toBe(true);
    expect(notice.lots[0]).toMatchObject({
      status: 'awarded',
      value: null,
      valueWithheld: true,
      receivedSubmissions: 1,
    });
    expect(notice.winnersFlat[0]).toEqual({
      name: 'Hako GmbH, Niederlassung Rhein-Ruhr',
      country: 'DE',
      nationalId: 'HRB 1314 OD',
      size: 'large',
    });
  });

  it('keeps non-awarded (clos-nw) notices with status no-award and no winners', () => {
    const notice = award('823233-2026');

    expect(notice.awardedLotCount).toBe(0);
    expect(notice.winnersFlat).toEqual([]);
    expect(notice.lots).toEqual([
      expect.objectContaining({ lotId: 'LOT-0001', status: 'no-award', winners: [] }),
    ]);
  });

  it('does not guess lot-to-winner mapping on multi-lot notices with misaligned flat arrays', () => {
    const notice = award('825143-2026');

    expect(notice.lots).toHaveLength(12);
    expect(notice.lots.map((l) => l.status)).toEqual([
      'no-award',
      'no-award',
      'no-award',
      'awarded',
      'awarded',
      'awarded',
      'no-award',
      'awarded',
      'awarded',
      'awarded',
      'awarded',
      'no-award',
    ]);
    // one "tenders" statistic per lot result: aligned, so it can be mapped
    expect(notice.lots.map((l) => l.receivedSubmissions)).toEqual([
      0, 0, 0, 3, 5, 9, 0, 3, 8, 4, 7, 0,
    ]);
    expect(notice.lots.every((l) => l.winners.length === 0 && l.value === null)).toBe(true);
    expect(notice.awardedLotCount).toBe(7);
    expect(notice.totalValue).toBe(485500);
    // organisation names are aligned with winner identifiers, winner-name is per tender
    expect(notice.winnersFlat).toHaveLength(6);
    expect(notice.winnersFlat[0]).toEqual({
      name: 'Med Trade srl',
      country: 'IT',
      nationalId: '01671790887',
      size: 'sme',
    });
    // San Marino is outside the 31 supported countries: TED ISO-3 code is kept
    expect(notice.winnersFlat[5]).toEqual({
      name: 'Pizzocri S.r.l.',
      country: 'SMR',
      nationalId: 'SM29433',
      size: 'sme',
    });
  });

  it('uses framework agreement maximum (BT-709) as fallback when the awarded value is a placeholder', () => {
    const notice = award('826578-2026');

    expect(notice.isFrameworkAgreement).toBe(true);
    expect(notice.totalValue).toBeNull();
    expect(notice.valueWithheld).toBe(true);
    expect(notice.frameworkMaximum).toBe(752000);
    expect(notice.lots.map((l) => l.frameworkMaximum)).toEqual([752000, 752000, 752000]);
    expect(notice.lots.map((l) => l.receivedSubmissions)).toEqual([8, 8, 7]);
    expect(notice.previousNoticeRefs).toEqual(['65ba03b7-1eff-4ec5-9450-a7fc1383cd6b-02']);
    expect(notice.winnersFlat.map((w) => w.nationalId).sort()).toEqual([
      '32992501008262',
      '38505261800050',
      '99882350431782',
    ]);
  });

  it('pairs winner names and IDs through organisation-name-tenderer (verified against the XML)', () => {
    const notice = award('826665-2026');

    expect(notice.winnersFlat).toEqual([
      {
        name: 'FUJIFILM HEALTHCARE ITALIA S.P.A.',
        country: 'IT',
        nationalId: '09435590154',
        size: 'large',
      },
      { name: 'OLYMPUS ITALIA S.R.L.', country: 'IT', nationalId: '10994940152', size: 'large' },
      {
        name: 'PENTAX Italia S.r.l.con Unico Socio',
        country: 'IT',
        nationalId: '11159150157',
        size: 'sme',
      },
    ]);
    expect(notice.lots.map((l) => l.receivedSubmissions)).toEqual([3, 4, 3, 3]);
  });

  it('assigns the single winner to the awarded lot of a mixed notice (open-nw + selec-w)', () => {
    const notice = award('818421-2026');

    expect(notice.lots).toEqual([
      expect.objectContaining({
        lotId: 'LOT-0002',
        status: 'awarded',
        receivedSubmissions: 3,
        value: 374750,
        frameworkMaximum: 3000000,
        winners: [expect.objectContaining({ name: 'nv Ghent Dredging', nationalId: '0415953915' })],
      }),
      expect.objectContaining({
        lotId: 'LOT-0001',
        status: 'open',
        winners: [],
        frameworkMaximum: null,
      }),
    ]);
    expect(notice.awardedLotCount).toBe(1);
  });

  it('keeps non-EUR currency codes without conversion', () => {
    const notice = award('822313-2026');

    expect(notice.currency).toBe('SEK');
    expect(notice.totalValue).toBe(900000);
    expect(notice.lots.every((l) => l.currency === 'SEK')).toBe(true);
  });

  it('returns null for malformed input', () => {
    expect(parseAwardNotice(null)).toBeNull();
    expect(parseAwardNotice({ 'notice-type': 'can-standard' })).toBeNull();
  });
});

describe('parseAwardSearchResponse', () => {
  it('parses all notices, the total count and the iteration token', () => {
    const parsed = parseAwardSearchResponse({ ...fixture, iterationNextToken: 'abc' });

    expect(parsed.notices).toHaveLength(8);
    expect(parsed.totalCount).toBe(8);
    expect(parsed.iterationNextToken).toBe('abc');
  });
});
