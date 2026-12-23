import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { BrainEngine } from '../../src/core/engine.ts';
import { isolatedSharedSkillsEngine } from '../helpers/shared-skills-engine.ts';

let engine: BrainEngine;
let disconnect: () => Promise<void>;
let embedding: Float32Array;
const entity = 'notes/duplicate-candidates';
const model = 'synthetic:model';

beforeAll(async () => {
  ({ engine, close: disconnect } = await isolatedSharedSkillsEngine());
  const [column] = await engine.executeRaw<{ dims: number }>(
    "SELECT atttypmod AS dims FROM pg_attribute WHERE attrelid = 'facts'::regclass AND attname = 'embedding'",
  );
  embedding = new Float32Array(column.dims);
  embedding[0] = 1;
  // Increasing the second coordinate moves each fact farther from the query.
  await engine.executeRaw(`INSERT INTO facts
    (source_id, entity_slug, fact, kind, visibility, source, embedding, embedding_model, embedded_text_hash)
    SELECT 'default', $1, 'claim ' || n, 'fact', 'private', 'test',
      (ARRAY[128, n]::real[] || array_fill(0::real, ARRAY[$2::int - 2]))::vector, $3, md5('claim ' || n)
    FROM generate_series(1, 160) n`, [entity, embedding.length, model]);
  // Disable SQL-function inlining so transaction statistics count the real withdrawal checks.
  await engine.executeRaw('ALTER FUNCTION gbrain_fact_fingerprint(text) SET search_path FROM CURRENT');
});

afterAll(async () => { await disconnect?.(); });

async function withdraw(first: number, last: number) {
  await engine.executeRaw(`INSERT INTO fact_withdrawals (source_id, visibility, subject, fact_hash)
    SELECT 'default', 'private', $1, gbrain_fact_fingerprint('claim ' || n)
    FROM generate_series($2::int, $3::int) n`, [entity, first, last]);
}

test('cosine dedup stops checking withdrawals after finding the nearest eligible facts', async () => {
  const candidates = (tx: BrainEngine) => tx.findCandidateDuplicates('default', entity, 'query', {
    embedding, embeddingModel: model, k: 5,
  });
  await withdraw(1, 1);
  await engine.transaction(async tx => {
    await tx.executeRaw("SET LOCAL track_functions = 'all'");
    expect((await candidates(tx)).map(row => row.fact)).toEqual(['claim 2', 'claim 3', 'claim 4', 'claim 5', 'claim 6']);
    const [stats] = await tx.executeRaw<{ calls: number }>(`SELECT calls::int FROM pg_stat_xact_user_functions
      WHERE funcid = 'gbrain_fact_fingerprint(text)'::regprocedure`);
    expect(stats?.calls).toBeGreaterThan(0);
    expect(stats.calls).toBeLessThanOrEqual(6);
  });

  // A fixed shortlist would miss all five eligible rows behind this withdrawn prefix.
  await withdraw(2, 64);
  expect((await candidates(engine)).map(row => row.fact)).toEqual(['claim 65', 'claim 66', 'claim 67', 'claim 68', 'claim 69']);
});
