import { afterAll, beforeAll, expect, test } from 'bun:test';
import { configureGateway, resetGateway } from '../../src/core/ai/gateway.ts';
import { operations, type OperationContext } from '../../src/core/operations.ts';
import { PGLiteEngine } from '../../src/core/pglite-engine.ts';
import { localCtx, newSource } from '../helpers/pinned-questions-fixture.ts';
import { planNodes, type PlanNode } from '../helpers/vector-index-walk-fixture.ts';

let engine: PGLiteEngine;
let sourceId: string;
const query = 'harbor ferry timetable';

beforeAll(async () => {
  configureGateway({ embedding_model: 'openai:text-embedding-3-large', embedding_dimensions: 1536, env: {} });
  engine = new PGLiteEngine();
  await engine.connect({});
  await engine.initSchema();
  sourceId = await newSource(engine);
  await engine.executeRaw(`INSERT INTO facts (source_id, visibility, source, fact, valid_from)
    SELECT $1, 'world', 'notes', fact, day::timestamptz FROM (VALUES
      ('Winter harbor ferry timetable', '2024-01-01'),
      ('Spring harbor ferry timetable', '2024-03-01'),
      ('Weekend harbor ferry timetable', '2024-01-10'),
      ('Withdrawn harbor ferry timetable', '2024-01-01'),
      ('Expired harbor ferry timetable', '2024-01-01')) AS seed(fact, day)`, [sourceId]);
  await engine.executeRaw(`UPDATE facts SET
    expired_at = CASE WHEN fact = 'Winter harbor ferry timetable' THEN '2024-03-01'::timestamptz ELSE '2024-01-15'::timestamptz END,
    superseded_by = (SELECT id FROM facts WHERE source_id = $1 AND fact = 'Spring harbor ferry timetable')
    WHERE source_id = $1 AND fact IN ('Winter harbor ferry timetable', 'Expired harbor ferry timetable')`, [sourceId]);
  await engine.executeRaw(`INSERT INTO fact_withdrawals (source_id, visibility, fact_hash)
    SELECT source_id, visibility, gbrain_fact_fingerprint(fact) FROM facts
    WHERE source_id = $1 AND fact = 'Withdrawn harbor ferry timetable'`, [sourceId]);
  await engine.executeRaw(`INSERT INTO facts (source_id, visibility, source, fact, valid_from)
    SELECT $1, 'world', 'notes', CASE WHEN i % 8 = 0 THEN 'Harbor inventory ' ELSE 'Warehouse inventory ' END || i, '2024-01-01'
    FROM generate_series(1, 4096) AS i`, [sourceId]);
  await engine.executeRaw('VACUUM ANALYZE facts');
}, 120_000);

afterAll(async () => { resetGateway(); await engine?.disconnect(); });

test('search with an end date checks saved-fact eligibility only for keyword candidates', async () => {
  const reads: Parameters<typeof engine.executeRaw>[] = [];
  const run = engine.executeRaw;
  engine.executeRaw = function (this: PGLiteEngine, ...args: Parameters<typeof run>) {
    if (args[0].includes(' AS pool_rank')) reads.push(args);
    return run.apply(this, args);
  } as typeof run;
  let facts: string[] = [];
  const ctx: OperationContext = {
    ...localCtx(engine, sourceId), remote: true,
    emitResponseMeta(key, value) {
      if (key === 'retrieval') facts = ((value as { saved_facts?: { fact: string }[] }).saved_facts ?? []).map(f => f.fact);
    },
  };
  try {
    const search = operations.find(op => op.name === 'search')!;
    await search.handler(ctx, { query, source_id: sourceId, until: '2024-02-01', match: 'keyword' });
  } finally {
    engine.executeRaw = run;
  }
  expect(facts).toEqual([
    expect.stringContaining('Weekend harbor ferry timetable'),
    expect.stringContaining('Winter harbor ferry timetable'),
  ]);
  expect(reads).toHaveLength(1);
  const [sql, params] = reads[0]!;
  const [row] = await engine.executeRaw<{ 'QUERY PLAN': { Plan: PlanNode }[] }>(`EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`, params);
  const nodes = planNodes(row!['QUERY PLAN'][0]!.Plan);
  const withdrawalScans = nodes.filter(n => n['Relation Name'] === 'fact_withdrawals');
  expect(withdrawalScans.length).toBeGreaterThan(0);
  // Five facts match the words. Even the filler matching one word should skip the withdrawal lookup.
  expect(Math.max(...withdrawalScans.map(n => n['Actual Loops']!))).toBeLessThanOrEqual(5);
  expect(nodes.map(n => n['Index Name']).filter(Boolean)).toContain('idx_facts_fts');
}, 120_000);
