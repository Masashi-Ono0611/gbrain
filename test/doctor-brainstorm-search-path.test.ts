import { afterAll, beforeAll, expect, test } from 'bun:test';
import { checkBrainstormHealth } from '../src/commands/doctor/checks/graph-embedding.ts';
import { PGLiteEngine } from '../src/core/pglite-engine.ts';

let engine: PGLiteEngine;

beforeAll(async () => {
  engine = new PGLiteEngine();
  await engine.connect({});
  await engine.initSchema();
});

afterAll(async () => {
  await engine.disconnect();
});

test('brainstorm readiness checks the pages table selected by the search path', async () => {
  await engine.executeRaw('CREATE SCHEMA legacy');
  await engine.executeRaw('CREATE TABLE legacy.pages (id integer)');
  await engine.executeRaw('SET search_path TO legacy, public');
  await engine.setConfig('search.track_retrieval', 'true');

  const missing = await checkBrainstormHealth(engine);
  expect(missing.message).toContain('pages.last_retrieved_at column missing');
  expect(missing.status).toBe('warn');

  await engine.setConfig('search.track_retrieval', 'off');
  expect((await checkBrainstormHealth(engine)).message).toContain('pages.last_retrieved_at column missing');

  await engine.executeRaw('SET search_path TO pg_catalog, public, legacy');
  const disabled = await checkBrainstormHealth(engine);
  expect(disabled.message).toContain('search.track_retrieval is explicitly off');
  expect(disabled.status).toBe('warn');
});
