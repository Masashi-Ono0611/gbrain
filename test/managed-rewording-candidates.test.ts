import { afterAll, beforeAll, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { configureGateway, resetGateway, __setChatTransportForTests, __setEmbedTransportForTests } from '../src/core/ai/gateway.ts';
import { runFactsBackstop } from '../src/core/facts/backstop.ts';
import { disposePersistenceConsumer } from '../src/core/persistence/service.ts';
import { PGLiteEngine } from '../src/core/pglite-engine.ts';
import { emptyHome, envForFile } from './helpers/with-env.ts';

const home = emptyHome();
envForFile({ GBRAIN_HOME: home });
const model = 'openai:text-embedding-3-small';
const dimensions = 1536;
const entity = 'projects/platform';
const slug = 'meetings/planning';
const sessionId = `sync:${slug}`;
const claim = 'The platform team ships a release every week.';
const page = {
  slug, type: 'meeting' as const, frontmatter: {},
  compiled_truth: 'The platform team ships a release every week. This edited planning note also includes the agenda for the next meeting.',
};
let engine: PGLiteEngine;

function vector(cosine: number) {
  const v = new Array<number>(dimensions).fill(0);
  v[0] = cosine;
  v[1] = Math.sqrt(1 - cosine * cosine);
  return v;
}

beforeAll(async () => {
  engine = new PGLiteEngine();
  await engine.connect({});
  configureGateway({ embedding_model: model, embedding_dimensions: dimensions, env: { OPENAI_API_KEY: 'test' } });
  await engine.initSchema();
  await engine.setConfig('embedding_model', model);
  await engine.setConfig('embedding_dimensions', String(dimensions));
  await engine.putPage(entity, { type: 'project', title: 'Platform', compiled_truth: 'Platform project.', timeline: '', frontmatter: {} });
  await engine.putPage(slug, { ...page, title: 'Planning', timeline: '' });
}, 60_000);

afterAll(async () => {
  __setChatTransportForTests(null);
  __setEmbedTransportForTests(null);
  resetGateway();
  await disposePersistenceConsumer(engine);
  await engine.disconnect();
  rmSync(home, { recursive: true, force: true });
});

test('managed re-extraction counts a same-page rewording behind a closer fact from another page', async () => {
  for (const [fact, session, score] of [
    ['The platform team releases weekly.', sessionId, 0.90],
    ['The platform team publishes weekly release notes.', 'sync:meetings/review', 0.93],
  ] as const) {
    await engine.insertFact({
      fact, entity_slug: entity, kind: 'fact', visibility: 'private', source: 'sync:import',
      source_session: session, embedding_model: model, embedding: Float32Array.from(vector(score)),
    }, { source_id: 'default' });
  }
  await engine.executeRaw('UPDATE persistence_brain SET enabled=true WHERE singleton=1');
  __setChatTransportForTests(async () => ({
    text: JSON.stringify({ facts: [{ fact: claim, kind: 'fact', entity, confidence: 1, notability: 'high' }] }),
    blocks: [], stopReason: 'end', model: 'test:stub', providerId: 'test',
    usage: { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0 },
  }));
  __setEmbedTransportForTests(async ({ values }) => ({
    values, embeddings: values.map(() => vector(1)), usage: { tokens: 1 }, warnings: [],
  }));

  const result = await runFactsBackstop(page, {
    engine, sourceId: 'default', source: 'sync:import', sessionId, mode: 'inline',
    remote: false, visibility: 'private', notabilityFilter: 'high-only',
  });
  expect(result).toMatchObject({ mode: 'inline', inserted: 1, duplicate: 0 });
  expect(result.mode === 'inline' && result.would_dedup_same_page).toBe(1);
  expect((await engine.listFactsBySession('default', sessionId)).map(row => row.fact).sort())
    .toEqual([claim, 'The platform team releases weekly.'].sort());
}, 120_000);
