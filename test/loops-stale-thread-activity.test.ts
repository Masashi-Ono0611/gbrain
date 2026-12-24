import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test';
import { importFromContent } from '../src/core/import-file.ts';
import { listOpenLoops, markStaleLoops, upsertOpenLoop } from '../src/core/loops/loops-store.ts';
import { PGLiteEngine } from '../src/core/pglite-engine.ts';
import { resetPgliteState } from './helpers/reset-pglite.ts';

let engine: PGLiteEngine;

beforeAll(async () => {
  engine = new PGLiteEngine();
  await engine.connect({});
  await engine.initSchema();
});

afterAll(async () => {
  await engine.disconnect();
});

beforeEach(async () => {
  await resetPgliteState(engine);
});

test('the stale sweep counts newer mail in the extracted loop’s own thread', async () => {
  const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  const original = daysAgo(100);
  const overdue = daysAgo(21);
  async function importThread(slug: string, thread: string, date: string, sourceId = 'default') {
    const markdown = `---\ntype: email\nthread_id: ${thread}\ndate: "${date}"\n---\nFollow-up on the review.\n`;
    const result = await importFromContent(engine, slug, markdown, { sourceId, sourcePath: `${slug}.md`, noEmbed: true });
    expect(result.status).toBe('imported');
  }
  async function extractLoop(key: string, slug: string, thread: string, dueAt: string | null) {
    await upsertOpenLoop(engine, {
      sourceId: 'default', dedupKey: key, detector: 'llm_extract', loopType: 'commitment_owed_to_me',
      summary: 'Waiting for the review', evidence: [{ page_slug: slug }], threadId: thread, pageSlug: slug,
      dueAt, lastActivityAt: original,
    });
  }

  await importThread('emails/review', 'review', original);
  await extractLoop('recent', 'emails/review', 'review', overdue);
  await extractLoop('different-thread', 'emails/review', 'previous', overdue);
  await importThread('emails/review', 'review', daysAgo(2));

  await importThread('emails/notes', 'notes', daysAgo(30));
  await extractLoop('quiet-overdue', 'emails/notes', 'notes', overdue);
  await extractLoop('undated', 'emails/notes', 'notes', null);
  await engine.executeRaw("INSERT INTO sources (id, name) VALUES ('other', 'other')");
  await importThread('emails/notes', 'notes', daysAgo(1), 'other');

  await importThread('emails/unknown-date', 'unknown-date', 'unavailable');
  await extractLoop('unknown-date', 'emails/unknown-date', 'unknown-date', overdue);

  await markStaleLoops(engine, 'default');
  const loops = await listOpenLoops(engine, { sourceIds: ['default'] });
  expect(Object.fromEntries(loops.map(loop => [loop.dedup_key, loop.status]))).toEqual({
    recent: 'open',
    'different-thread': 'stale',
    'quiet-overdue': 'stale',
    undated: 'open',
    'unknown-date': 'stale',
  });
});
