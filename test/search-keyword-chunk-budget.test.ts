import { afterAll, beforeAll, expect, test } from 'bun:test';
import { PGLiteEngine } from '../src/core/pglite-engine.ts';
import { estimateTokens } from '../src/core/search/token-budget.ts';
import { dispatchToolCall } from '../src/mcp/dispatch.ts';
import { seedPage, visibleNextFromMcp } from './helpers/keyword-paging-fixture.ts';
import { withEnv } from './helpers/with-env.ts';

let engine: PGLiteEngine;
const query = 'quasar';
const search = (args: Record<string, unknown>) => withEnv({ GBRAIN_BACKUP_CHECK: '0' }, () =>
  dispatchToolCall(engine, 'search', args, { remote: true, transport: 'http', sourceId: 'default' }));

beforeAll(async () => {
  engine = new PGLiteEngine();
  await engine.connect({});
  await engine.initSchema();
  for (let i = 0; i < 4; i++) {
    await seedPage(engine, `notes/ledger-${i}`, `The ${query} ledger. ${'Quarterly inventory. '.repeat(30)}`);
  }
}, 180_000);

afterAll(async () => { await engine?.disconnect(); });

test('keyword pages keep their identities and cursor when the configured budget limits chunk text', async () => {
  const args = { query, match: 'keyword', limit: 3 };
  const uncapped = await search(args);
  expect(uncapped.isError).toBeFalsy();
  type Row = { slug: string; title: string; chunk_text: string; evidence_omitted?: boolean };
  const original: Row[] = JSON.parse(uncapped.content[0]!.text);
  expect(original).toHaveLength(3);
  expect(original.every(row => row.chunk_text.includes('Quarterly inventory'))).toBe(true);
  const titleCost = original.reduce((sum, row) => sum + estimateTokens(row.title), 0);
  const budget = titleCost + estimateTokens(original[0]!.chunk_text);
  await engine.setConfig('search.tokenBudget', String(budget));

  const capped = await search(args);
  expect(capped.isError).toBeFalsy();
  const rows: Row[] = JSON.parse(capped.content[0]!.text);
  expect(rows.map(row => row.slug)).toEqual(original.map(row => row.slug));
  expect(rows[0]!.chunk_text).toBe(original[0]!.chunk_text);
  expect(rows.slice(1).map(row => [row.chunk_text.length, row.evidence_omitted])).toEqual([[0, true], [0, true]]);
  expect(capped.content.some(block => block.text.includes('evidence_omitted: true') && block.text.includes('get_page'))).toBe(true);
  const next = visibleNextFromMcp(capped);
  expect(next).toEqual(visibleNextFromMcp(uncapped));
  expect(next).toBeDefined();
  const last = await search(next!);
  expect(last.isError).toBeFalsy();
  const tail: Row[] = JSON.parse(last.content[0]!.text);
  expect(tail).toHaveLength(1);
  expect(rows.map(row => row.slug)).not.toContain(tail[0]!.slug);
  expect(tail[0]!.chunk_text).toContain('Quarterly inventory');

  const override = await search({ ...args, return_unit: 'chunk', token_budget: budget * 3 });
  expect(override.isError).toBeFalsy();
  const overridden: Row[] = JSON.parse(override.content[0]!.text);
  expect(overridden.map(row => row.chunk_text)).toEqual(original.map(row => row.chunk_text));
});
