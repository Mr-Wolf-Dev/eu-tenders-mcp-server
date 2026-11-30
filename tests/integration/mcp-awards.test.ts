import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import awardsFixture from '../fixtures/ted-awards-search-response.json' with { type: 'json' };
import { parseAwardSearchResponse } from '../../src/domain/award-parser.js';
import type { FilterCriteria } from '../../src/domain/tender-schema.js';
import type { AwardSource } from '../../src/ports/award-source.js';
import type { BillingEventName, BillingMeter } from '../../src/ports/billing-meter.js';
import type { TenderSource } from '../../src/ports/tender-source.js';
import { createMcpHttpServer } from '../../src/adapters/mcp-server.js';

const { notices } = parseAwardSearchResponse(awardsFixture);

describe('search_awards MCP tool', () => {
  const charges: Array<{ eventName: BillingEventName; count: number }> = [];
  const calls = { criteria: [] as FilterCriteria[], xml: 0, resolve: 0 };
  const billing: BillingMeter = {
    async charge(eventName, count = 1) {
      charges.push({ eventName, count });
    },
  };
  const tenderSource: TenderSource = {
    async searchTenders() {
      return [];
    },
    async getTenderById() {
      return null;
    },
  };
  const awardSource: AwardSource = {
    async *searchAwards(criteria) {
      calls.criteria.push(criteria);
      yield notices.slice(0, criteria.maxItems);
    },
    async fetchNoticeXml() {
      calls.xml += 1;
      return '';
    },
    async resolveContractNotices() {
      calls.resolve += 1;
      return new Map([
        ['818421-2026', { contractNoticeId: '456556-2026', method: 'procedure-id' as const }],
      ]);
    },
  };

  let baseUrl = '';
  let closeServer: () => Promise<void>;

  beforeAll(async () => {
    const server = createMcpHttpServer({ source: tenderSource, awardSource, billing });
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        resolve();
      });
    });
    closeServer = () =>
      new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  });

  afterAll(async () => {
    await closeServer();
  });

  async function connect() {
    const client = new Client({ name: 'test-mcp-client', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`));
    await client.connect(transport);
    return { client, transport };
  }

  it('is listed next to the existing tools', async () => {
    const { client, transport } = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'get_tender_details',
      'search_awards',
      'search_eu_tenders',
    ]);
    await transport.close();
  });

  it('returns award records without XML downloads and charges one mcp-query', async () => {
    charges.length = 0;
    const { client, transport } = await connect();

    const result = await client.callTool({
      name: 'search_awards',
      arguments: { country: 'IT', cpv: '33', publishedFrom: '2026-11-01', limit: 2 },
    });
    const text = (result.content as Array<{ type: string; text: string }>)[0]?.text ?? '';
    const parsed = JSON.parse(text) as {
      count: number;
      awards: Array<{ noticeId: string; contractNoticeId: string | null }>;
    };

    expect(parsed.count).toBe(2);
    expect(parsed.awards.map((a) => a.noticeId)).toEqual(['818421-2026', '822313-2026']);
    expect(parsed.awards[0]?.contractNoticeId).toBeNull();
    expect(calls.criteria.at(-1)).toMatchObject({
      countries: ['IT'],
      cpvCodes: ['33000000'],
      publishedFrom: '2026-11-01',
      maxItems: 2,
    });
    expect(calls.xml).toBe(0);
    expect(calls.resolve).toBe(0);
    expect(charges).toEqual([{ eventName: 'mcp-query', count: 1 }]);
    await transport.close();
  });

  it('links to the contract notice only on request', async () => {
    const { client, transport } = await connect();

    const result = await client.callTool({
      name: 'search_awards',
      arguments: { limit: 1, resolveContractNotice: true },
    });
    const text = (result.content as Array<{ type: string; text: string }>)[0]?.text ?? '';
    const parsed = JSON.parse(text) as {
      awards: Array<{ contractNoticeId: string | null; contractNoticeMethod: string | null }>;
    };

    expect(parsed.awards[0]).toMatchObject({
      contractNoticeId: '456556-2026',
      contractNoticeMethod: 'procedure-id',
    });
    expect(calls.resolve).toBe(1);
    await transport.close();
  });

  it('rejects limit above 25', async () => {
    const { client, transport } = await connect();

    const result = await client.callTool({ name: 'search_awards', arguments: { limit: 26 } });

    expect(result.isError).toBe(true);
    await transport.close();
  });
});
