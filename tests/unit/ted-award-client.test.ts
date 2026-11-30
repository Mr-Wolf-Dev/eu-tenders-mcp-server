import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { http, HttpResponse, passthrough } from 'msw';
import { setupServer } from 'msw/node';
import awardsFixture from '../fixtures/ted-awards-search-response.json' with { type: 'json' };
import byProcedure from '../fixtures/ted-awards-by-procedure.json' with { type: 'json' };
import byNoticeIdentifier from '../fixtures/ted-awards-by-notice-identifier.json' with { type: 'json' };
import byInternalRef from '../fixtures/ted-awards-by-internal-ref.json' with { type: 'json' };
import { TedHttpClient } from '../../src/adapters/ted-http-client.js';
import { parseAwardNotice } from '../../src/domain/award-parser.js';
import type { AwardNotice } from '../../src/domain/award-schema.js';
import type { FilterCriteria } from '../../src/domain/tender-schema.js';

const TED_SEARCH_URL = 'https://api.ted.europa.eu/v3/notices/search';
const server = setupServer();

beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

interface SearchBody {
  query: string;
  fields: string[];
  limit: number;
  page?: number;
  scope?: string;
  paginationMode?: string;
  iterationNextToken?: string;
}

function notice(id: string): AwardNotice {
  const parsed = parseAwardNotice(
    awardsFixture.notices.find((n) => n['publication-number'] === id),
  );
  if (!parsed) {
    throw new Error(`fixture ${id} did not parse`);
  }
  return parsed;
}

async function collect(iterable: AsyncIterable<AwardNotice[]>): Promise<AwardNotice[][]> {
  const pages: AwardNotice[][] = [];
  for await (const page of iterable) {
    pages.push(page);
  }
  return pages;
}

const baseCriteria: FilterCriteria = { countries: [], cpvCodes: [], maxItems: 10 };

describe('TedHttpClient.searchAwards', () => {
  it('queries eForms CAN types with ALL scope, award fields and no deadline clauses', async () => {
    let body: SearchBody | undefined;
    server.use(
      http.post(TED_SEARCH_URL, async ({ request }) => {
        body = (await request.json()) as SearchBody;
        return HttpResponse.json(awardsFixture);
      }),
    );

    const client = new TedHttpClient({ retryDelayMs: 0 });
    const pages = await collect(
      client.searchAwards({
        countries: ['IT', 'DE'],
        cpvCodes: ['45'],
        minBudget: 100000,
        publishedFrom: '2026-11-01',
        minDeadline: '2026-12-01',
        maxItems: 10,
      }),
    );

    expect(body?.query).toContain('notice-type IN (can-standard can-social can-desg)');
    expect(body?.query).toContain('buyer-country IN (ITA DEU)');
    expect(body?.query).toContain('classification-cpv IN (45000000)');
    expect(body?.query).toContain('(result-value-notice >= 100000 OR tender-value >= 100000)');
    expect(body?.query).toContain('publication-date >= 20261101');
    expect(body?.query).not.toContain('deadline');
    expect(body?.query.endsWith('SORT BY publication-date DESC')).toBe(true);
    expect(body?.scope).toBe('ALL');
    expect(body?.fields).toEqual(
      expect.arrayContaining([
        'winner-name',
        'winner-identifier',
        'BT-142-LotResult',
        'BT-709-LotResult',
        'received-submissions-type-val',
        'procedure-identifier',
        'previous-notice-id-proc',
        'internal-identifier-proc',
      ]),
    );
    expect(pages.flat().map((n) => n.noticeId)).toHaveLength(8);
  });

  it('caps the page limit at 250 and keeps it constant across pages (page x limit arithmetic)', async () => {
    const requests: Array<{ page?: number; limit: number }> = [];
    server.use(
      http.post(TED_SEARCH_URL, async ({ request }) => {
        const body = (await request.json()) as SearchBody;
        requests.push({ page: body.page, limit: body.limit });
        const notices = Array.from({ length: body.limit }, (_, i) => ({
          ...awardsFixture.notices[0],
          'publication-number': `${body.page}${i}-2026`,
        }));
        return HttpResponse.json({ totalNoticeCount: 1000, notices });
      }),
    );

    const client = new TedHttpClient({ pageSize: 500, retryDelayMs: 0 });
    const pages = await collect(client.searchAwards({ ...baseCriteria, maxItems: 300 }));

    expect(requests).toEqual([
      { page: 1, limit: 250 },
      { page: 2, limit: 250 },
    ]);
    expect(pages.flat()).toHaveLength(300);
  });

  it('switches to ITERATION pagination when maxItems exceeds the page x limit window', async () => {
    const bodies: SearchBody[] = [];
    server.use(
      http.post(TED_SEARCH_URL, async ({ request }) => {
        const body = (await request.json()) as SearchBody;
        bodies.push(body);
        const step = bodies.length;
        return HttpResponse.json({
          totalNoticeCount: 6,
          notices: awardsFixture.notices.slice((step - 1) * 2, step * 2),
          iterationNextToken: step < 3 ? `token-${step}` : null,
        });
      }),
    );

    const client = new TedHttpClient({ pageSize: 2, searchWindow: 4, retryDelayMs: 0 });
    const pages = await collect(client.searchAwards({ ...baseCriteria, maxItems: 6 }));

    expect(bodies.map((b) => [b.paginationMode, b.page, b.iterationNextToken])).toEqual([
      ['ITERATION', undefined, undefined],
      ['ITERATION', undefined, 'token-1'],
      ['ITERATION', undefined, 'token-2'],
    ]);
    expect(pages.flat()).toHaveLength(6);
  });

  it('honours Retry-After on 429 before retrying', async () => {
    const slept: number[] = [];
    let attempts = 0;
    server.use(
      http.post(TED_SEARCH_URL, () => {
        attempts += 1;
        if (attempts === 1) {
          return new HttpResponse(null, { status: 429, headers: { 'Retry-After': '2' } });
        }
        return HttpResponse.json(awardsFixture);
      }),
    );

    const client = new TedHttpClient({
      retryDelayMs: 7,
      sleep: async (ms) => {
        slept.push(ms);
      },
    });
    await collect(client.searchAwards(baseCriteria));

    expect(attempts).toBe(2);
    expect(slept).toEqual([2000]);
  });

  it('aborts a request that exceeds the timeout', async () => {
    // Real slow local server: got's timeout must fire on a live socket, not on an msw mock.
    const slow = createServer((_req, res) => {
      setTimeout(() => res.end('{}'), 500);
    });
    await new Promise<void>((resolve) => slow.listen(0, '127.0.0.1', () => resolve()));
    const { port } = slow.address() as AddressInfo;
    server.use(http.post(`http://127.0.0.1:${port}/`, () => passthrough()));

    const client = new TedHttpClient({
      baseUrl: `http://127.0.0.1:${port}/`,
      timeoutMs: 50,
      maxRetries: 1,
      retryDelayMs: 0,
    });

    try {
      await expect(collect(client.searchAwards(baseCriteria))).rejects.toThrow(/timeout/i);
    } finally {
      slow.closeAllConnections();
      await new Promise<void>((resolve) => slow.close(() => resolve()));
    }
  });
});

describe('TedHttpClient.fetchNoticeXml', () => {
  it('downloads the notice XML from its xmlUrl', async () => {
    const xml = readFileSync(new URL('../fixtures/xml/826665-2026.xml', import.meta.url), 'utf8');
    server.use(
      http.get('https://ted.europa.eu/en/notice/826665-2026/xml', () =>
        HttpResponse.text(xml, { headers: { 'Content-Type': 'application/xml' } }),
      ),
    );

    const client = new TedHttpClient({ retryDelayMs: 0 });
    const body = await client.fetchNoticeXml(notice('826665-2026'));

    expect(body).toContain('efac:NoticeResult');
  });

  it('throws on a non-retryable HTTP error', async () => {
    server.use(
      http.get(
        'https://ted.europa.eu/en/notice/826665-2026/xml',
        () => new HttpResponse(null, { status: 404 }),
      ),
    );

    const client = new TedHttpClient({ retryDelayMs: 0 });

    await expect(client.fetchNoticeXml(notice('826665-2026'))).rejects.toThrow('HTTP 404');
  });
});

describe('TedHttpClient.resolveContractNotices (3-step cascade)', () => {
  function useCascadeHandlers(counter: Record<string, number> = {}) {
    server.use(
      http.post(TED_SEARCH_URL, async ({ request }) => {
        const { query } = (await request.json()) as SearchBody;
        const key = query.split(' ')[0] ?? '';
        counter[key] = (counter[key] ?? 0) + 1;
        if (query.startsWith('procedure-identifier IN')) {
          return HttpResponse.json(byProcedure);
        }
        if (query.startsWith('notice-identifier IN')) {
          return HttpResponse.json(byNoticeIdentifier);
        }
        if (query.startsWith('publication-number IN') && query.includes('648637-2026')) {
          return HttpResponse.json({
            totalNoticeCount: 1,
            notices: [{ 'publication-number': '648637-2026', 'notice-type': 'cn-standard' }],
          });
        }
        if (
          query.includes(
            'internal-identifier-proc = "1d8a0cad-2159-40b1-a5bb-85a23822829a@2188-G-74"',
          )
        ) {
          return HttpResponse.json(byInternalRef);
        }
        return HttpResponse.json({ totalNoticeCount: 0, notices: [] });
      }),
    );
  }

  it('links by procedure identifier first, picking the earliest contract notice', async () => {
    const counter: Record<string, number> = {};
    useCascadeHandlers(counter);
    const client = new TedHttpClient({ retryDelayMs: 0 });

    const links = await client.resolveContractNotices([
      notice('826665-2026'),
      notice('822313-2026'),
    ]);

    expect(links.get('826665-2026')).toEqual({
      contractNoticeId: '325274-2025',
      method: 'procedure-id',
    });
    expect(links.get('822313-2026')).toEqual({
      contractNoticeId: '633580-2026',
      method: 'procedure-id',
    });
    expect(counter['procedure-identifier']).toBe(1);
  });

  it('falls back to previous-notice-id-proc in both formats (publication number and UUID-NN)', async () => {
    useCascadeHandlers();
    const client = new TedHttpClient({ retryDelayMs: 0 });
    const uuidRef: AwardNotice = {
      ...notice('822313-2026'),
      procedureId: '00000000-0000-0000-0000-000000000000',
    };

    const links = await client.resolveContractNotices([notice('824656-2026'), uuidRef]);

    expect(links.get('824656-2026')).toEqual({
      contractNoticeId: '648637-2026',
      method: 'previous-notice',
    });
    expect(links.get('822313-2026')).toEqual({
      contractNoticeId: '633580-2026',
      method: 'previous-notice',
    });
  });

  it('falls back to internal-identifier-proc only when the buyer identifier matches (Italian eSender UUID gap)', async () => {
    useCascadeHandlers();
    const client = new TedHttpClient({ retryDelayMs: 0 });
    // As observed in the gate sample: no previous-notice reference and a regenerated procedure UUID.
    const italian: AwardNotice = { ...notice('824656-2026'), previousNoticeRefs: [] };
    const otherBuyer: AwardNotice = {
      ...italian,
      noticeId: '999999-2026',
      buyerNationalIds: ['99999999999'],
    };

    const links = await client.resolveContractNotices([italian, otherBuyer, notice('823233-2026')]);

    expect(links.get('824656-2026')).toEqual({
      contractNoticeId: '648637-2026',
      method: 'internal-ref',
    });
    expect(links.has('999999-2026')).toBe(false);
    expect(links.has('823233-2026')).toBe(false);
  });

  it('does not fail when a lookup step errors: later steps still run', async () => {
    server.use(
      http.post(TED_SEARCH_URL, async ({ request }) => {
        const { query } = (await request.json()) as SearchBody;
        if (query.startsWith('procedure-identifier IN')) {
          return new HttpResponse(null, { status: 500 });
        }
        return HttpResponse.json({
          totalNoticeCount: 1,
          notices: [{ 'publication-number': '648637-2026', 'notice-type': 'cn-standard' }],
        });
      }),
    );
    const client = new TedHttpClient({ retryDelayMs: 0, maxRetries: 1 });

    const links = await client.resolveContractNotices([notice('824656-2026')]);

    expect(links.get('824656-2026')?.method).toBe('previous-notice');
  });
});
