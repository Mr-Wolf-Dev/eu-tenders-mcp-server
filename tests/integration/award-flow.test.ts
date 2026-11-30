import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import awardsFixture from '../fixtures/ted-awards-search-response.json' with { type: 'json' };
import tendersFixture from '../fixtures/ted-search-response.json' with { type: 'json' };
import { parseAwardSearchResponse } from '../../src/domain/award-parser.js';
import type { AwardNotice, ContractNoticeLink } from '../../src/domain/award-schema.js';
import { parseTedSearchResponse } from '../../src/domain/ted-parser.js';
import type { AwardSource } from '../../src/ports/award-source.js';
import type { BillingEventName, BillingMeter } from '../../src/ports/billing-meter.js';
import type { TenderSource } from '../../src/ports/tender-source.js';
import { runAwardExtraction, runExtraction } from '../../src/adapters/apify-actor.js';

const { notices: fixtureAwards } = parseAwardSearchResponse(awardsFixture);
const XML_FIXTURES = new Set(['818421-2026', '822313-2026', '826665-2026']);

interface FakeAwardSourceOptions {
  pages?: AwardNotice[][];
  failAfterPages?: number;
  links?: Map<string, ContractNoticeLink>;
}

function createFakeAwardSource(options: FakeAwardSourceOptions = {}) {
  const calls = { xml: [] as string[], resolve: 0 };
  const pages = options.pages ?? [fixtureAwards.slice(0, 4), fixtureAwards.slice(4)];
  const source: AwardSource = {
    async *searchAwards() {
      let served = 0;
      for (const page of pages) {
        if (options.failAfterPages !== undefined && served >= options.failAfterPages) {
          throw new Error('TED API responded with HTTP 503');
        }
        served += 1;
        yield page;
      }
    },
    async fetchNoticeXml(notice) {
      calls.xml.push(notice.noticeId);
      if (!XML_FIXTURES.has(notice.noticeId)) {
        throw new Error('TED notice XML responded with HTTP 500');
      }
      return readFileSync(
        new URL(`../fixtures/xml/${notice.noticeId}.xml`, import.meta.url),
        'utf8',
      );
    },
    async resolveContractNotices() {
      calls.resolve += 1;
      return (
        options.links ??
        new Map<string, ContractNoticeLink>([
          ['826665-2026', { contractNoticeId: '325274-2025', method: 'procedure-id' }],
          ['824656-2026', { contractNoticeId: '648637-2026', method: 'internal-ref' }],
        ])
      );
    },
  };
  return { source, calls };
}

function createSpyBilling() {
  const charges: Array<{ eventName: BillingEventName; count: number }> = [];
  const meter: BillingMeter = {
    async charge(eventName, count = 1) {
      charges.push({ eventName, count });
    },
  };
  return { meter, charges };
}

function createSink() {
  const batches: AwardNotice[][] = [];
  return {
    batches,
    pushData: async (items: AwardNotice[]) => {
      batches.push(items);
    },
  };
}

describe('runAwardExtraction (noticeKind: award)', () => {
  it('pushes one record per notice incrementally and charges award-notice only for awarded notices with a named winner', async () => {
    const { source, calls } = createFakeAwardSource();
    const { meter, charges } = createSpyBilling();
    const sink = createSink();

    const records = await runAwardExtraction(
      { noticeKind: 'award', countries: ['IT'], maxItems: 50 },
      { awardSource: source, billing: meter, pushData: sink.pushData, log: () => {} },
    );

    expect(records).toHaveLength(8);
    expect(sink.batches.map((b) => b.length)).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);
    // XML only for multi-lot notices with an awarded lot
    expect(calls.xml).toEqual([
      '818421-2026',
      '822313-2026',
      '825143-2026',
      '826578-2026',
      '826665-2026',
    ]);

    const byId = new Map(records.map((r) => [r.noticeId, r]));
    expect(byId.get('826665-2026')).toMatchObject({
      lotDetailSource: 'xml',
      contractNoticeId: '325274-2025',
      contractNoticeUrl: 'https://ted.europa.eu/en/notice/-/detail/325274-2025',
      contractNoticeMethod: 'procedure-id',
    });
    expect(byId.get('824656-2026')?.contractNoticeMethod).toBe('internal-ref');
    // a failing XML download does not fail the run: the record keeps the search detail, flagged
    expect(byId.get('825143-2026')).toMatchObject({
      lotDetailSource: 'search',
      lotDetailError: 'TED notice XML responded with HTTP 500',
    });

    // charged: 818421, 822313, 824656, 825719, 826665 — not 823233 (clos-nw) nor the two XML failures
    expect(charges).toEqual(
      Array.from({ length: 5 }, () => ({ eventName: 'award-notice', count: 1 })),
    );
  });

  it('skips the XML download when lotDetail is false and still charges complete search records', async () => {
    const { source, calls } = createFakeAwardSource();
    const { meter, charges } = createSpyBilling();
    const sink = createSink();

    const records = await runAwardExtraction(
      { noticeKind: 'award', lotDetail: false },
      { awardSource: source, billing: meter, pushData: sink.pushData, log: () => {} },
    );

    expect(calls.xml).toEqual([]);
    expect(records.every((r) => r.lotDetailSource === 'search' && r.lotDetailError === null)).toBe(
      true,
    );
    expect(charges).toHaveLength(7);
  });

  it('skips contract-notice resolution when resolveContractNotice is false', async () => {
    const { source, calls } = createFakeAwardSource();
    const { meter } = createSpyBilling();
    const sink = createSink();

    const records = await runAwardExtraction(
      { noticeKind: 'award', resolveContractNotice: false, lotDetail: false },
      { awardSource: source, billing: meter, pushData: sink.pushData, log: () => {} },
    );

    expect(calls.resolve).toBe(0);
    expect(records.every((r) => r.contractNoticeId === null)).toBe(true);
  });

  it('warns when the publication window reaches legacy pre-eForms notices', async () => {
    const { source } = createFakeAwardSource({ pages: [] });
    const { meter } = createSpyBilling();
    const messages: string[] = [];

    await runAwardExtraction(
      { noticeKind: 'award', publishedFrom: '2023-06-01', minDeadline: '2026-01-01' },
      {
        awardSource: source,
        billing: meter,
        pushData: async () => {},
        log: (m) => messages.push(m),
      },
    );

    expect(messages.some((m) => m.includes('2024-03-01'))).toBe(true);
    expect(messages.some((m) => m.includes('minDeadline'))).toBe(true);
  });

  it('keeps records already pushed and charged when a later search page fails', async () => {
    const { source } = createFakeAwardSource({ failAfterPages: 1 });
    const { meter, charges } = createSpyBilling();
    const sink = createSink();

    await expect(
      runAwardExtraction(
        { noticeKind: 'award', lotDetail: false },
        { awardSource: source, billing: meter, pushData: sink.pushData, log: () => {} },
      ),
    ).rejects.toThrow('HTTP 503');

    expect(sink.batches.flat().map((r) => r.noticeId)).toEqual([
      '818421-2026',
      '822313-2026',
      '823233-2026',
      '824656-2026',
    ]);
    expect(charges).toHaveLength(3);
  });

  it('deduplicates notices across pages and stops at maxItems', async () => {
    const first = fixtureAwards[0]!;
    const { source } = createFakeAwardSource({ pages: [[first, first], fixtureAwards.slice(1)] });
    const { meter } = createSpyBilling();
    const sink = createSink();

    const records = await runAwardExtraction(
      { noticeKind: 'award', lotDetail: false, resolveContractNotice: false, maxItems: 3 },
      { awardSource: source, billing: meter, pushData: sink.pushData, log: () => {} },
    );

    expect(records.map((r) => r.noticeId)).toEqual(['818421-2026', '822313-2026', '823233-2026']);
  });
});

describe('runExtraction (dispatch by noticeKind)', () => {
  const { tenders } = parseTedSearchResponse(tendersFixture);
  const tenderSource: TenderSource = {
    async searchTenders() {
      return tenders;
    },
    async getTenderById() {
      return null;
    },
  };

  it('defaults to competition notices (existing behaviour)', async () => {
    const { meter, charges } = createSpyBilling();
    const pushed: unknown[] = [];

    await runExtraction(
      { countries: ['IT'], maxItems: 10 },
      {
        source: tenderSource,
        billing: meter,
        pushData: async (items) => void pushed.push(...items),
      },
    );

    expect(pushed).toHaveLength(2);
    expect(charges).toEqual([{ eventName: 'tender-extracted', count: 2 }]);
  });

  it('routes noticeKind award to the award source', async () => {
    const { source } = createFakeAwardSource({ pages: [fixtureAwards.slice(5, 6)] });
    const { meter, charges } = createSpyBilling();

    await runExtraction(
      { noticeKind: 'award', lotDetail: false },
      {
        source: tenderSource,
        awardSource: source,
        billing: meter,
        pushData: async () => {},
        log: () => {},
      },
    );

    expect(charges).toEqual([{ eventName: 'award-notice', count: 1 }]);
  });

  it('rejects an unknown noticeKind', async () => {
    const { meter } = createSpyBilling();

    await expect(
      runExtraction(
        { noticeKind: 'veat' },
        { source: tenderSource, billing: meter, pushData: async () => {} },
      ),
    ).rejects.toThrow();
  });
});
