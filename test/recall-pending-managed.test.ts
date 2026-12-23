import { afterAll, beforeAll, expect, test } from 'bun:test';
import { PGLiteEngine } from '../src/core/pglite-engine.ts';
import type { NewFact } from '../src/core/engine.ts';
import { operationsByName } from '../src/core/operations.ts';
import { localCtx } from './helpers/pinned-questions-fixture.ts';

let engine: PGLiteEngine;

beforeAll(async () => {
  engine = new PGLiteEngine();
  await engine.connect({ database_url: '' });
  await engine.initSchema();
});

afterAll(async () => {
  await engine.disconnect();
});

test('managed recall counts only facts that can enter a consolidation bucket', async () => {
  const source = 'default';
  const entity = 'topics/pending';
  await engine.putPage(entity, { type: 'concept', title: 'Pending', compiled_truth: '' });
  await engine.putPage('notes/restricted', {
    type: 'note', title: 'Restricted', compiled_truth: '', frontmatter: { readable_by: ['group:review'] },
  });
  await engine.executeRaw('INSERT INTO access_policy_state (source_id) VALUES ($1)', [source]);
  await engine.executeRaw(`
    INSERT INTO access_rules (source_id, rule_id, prefix, readable_by, revision, covers_derived)
    VALUES ($1, 'review', 'review/', ARRAY['group:review'], 1, true)
  `, [source]);
  await engine.putPage('review/entry', { type: 'note', title: 'Folder entry', compiled_truth: '' });
  const add = (fact: string, fields: Partial<NewFact> = {}) =>
    engine.insertFact({ fact, source: 'test', entity_slug: entity, visibility: 'world', ...fields }, { source_id: source });

  await add('Unattributed public claim');
  await add('Public claim from the user', { attributed_to: 'user' });
  await add('Private claim', { visibility: 'private' });
  await add('World claim from a page naming readers', { source_session: 'put_page:notes/restricted' });
  await add('World claim from a restricted folder', { source_session: 'sync:review/entry' });
  await add('Claim from the assistant', { attributed_to: 'assistant' });
  await add('Claim without a target page', { entity_slug: 'topics/missing' });
  await engine.executeRaw('UPDATE persistence_brain SET enabled = true WHERE singleton = 1');

  const result = await operationsByName.recall.handler(localCtx(engine, source), { include_pending: true }) as {
    pending_consolidation_count?: number;
  };
  expect(result.pending_consolidation_count).toBe(2);
});
