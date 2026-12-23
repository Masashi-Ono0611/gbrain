import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import { runGraphQuery } from '../src/commands/graph-query.ts';
import { PGLiteEngine } from '../src/core/pglite-engine.ts';

let engine: PGLiteEngine;

beforeAll(async () => {
  engine = new PGLiteEngine();
  await engine.connect({});
  await engine.initSchema();
  for (const slug of ['notes/focus', 'notes/source', 'notes/target', 'notes/detail']) {
    await engine.putPage(slug, { type: 'note', title: slug, compiled_truth: '', timeline: '' });
  }
  await engine.addLink('notes/source', 'notes/focus', '', 'mentions');
  await engine.addLink('notes/focus', 'notes/target', '', 'mentions');
  await engine.addLink('notes/target', 'notes/focus', '', 'mentions');
  await engine.addLink('notes/target', 'notes/target', '', 'mentions');
  await engine.addLink('notes/source', 'notes/detail', '', 'mentions');
});

afterAll(async () => {
  await engine.disconnect();
});

async function tree(slug: string, direction: string, depth: string) {
  const log = spyOn(console, 'log').mockImplementation(() => {});
  try {
    await runGraphQuery(engine, [slug, '--direction', direction, '--depth', depth, '--source', 'default']);
    return log.mock.calls.map(([line]) => line);
  } finally {
    log.mockRestore();
  }
}

test('both shows the same incoming edge as in for an inbound-only page', async () => {
  const inbound = ['[depth 0] notes/detail', '  <-mentions-- notes/source (depth 1)'];
  expect(await tree('notes/detail', 'in', '1')).toEqual(inbound);
  expect(await tree('notes/detail', 'out', '1')).toEqual(['No edges found from notes/detail.']);
  expect(await tree('notes/detail', 'both', '1')).toEqual(inbound);
});

test('both prints each edge once and follows an incoming edge to its outgoing neighbor', async () => {
  const lines = await tree('notes/focus', 'both', '2');
  expect(lines.toSorted()).toEqual([
    '[depth 0] notes/focus',
    '  <-mentions-- notes/source (depth 1)',
    '    --mentions-> notes/detail (depth 2)',
    '  --mentions-> notes/target (depth 1)',
    '  <-mentions-- notes/target (depth 1)',
    '    --mentions-> notes/target (depth 2)',
  ].toSorted());
});
