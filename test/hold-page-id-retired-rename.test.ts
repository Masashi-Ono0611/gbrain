import { afterAll, beforeAll, expect, test } from 'bun:test';
import { runMigrations } from '../src/core/migrate.ts';
import { PGLiteEngine } from '../src/core/pglite-engine.ts';
import { listWriteGateHolds } from '../src/core/write-gate-store.ts';

let engine: PGLiteEngine;
beforeAll(async () => {
  engine = new PGLiteEngine();
  await engine.connect({});
  await engine.initSchema();
}, 180_000);
afterAll(async () => { await engine.disconnect(); });

test('a legacy hold keeps its payload id as a candidate when its last rename destination is retired', async () => {
  const source = { sourceId: 'default' };
  const page = (slug: string) => engine.putPage(slug, { type: 'note', title: slug, compiled_truth: '', timeline: '' }, source);
  const original = await page('notes/original');
  const moved = await page('notes/moved');
  const payload = await page('notes/payload');

  await engine.executeRaw('ALTER TABLE write_gate_holds DROP COLUMN page_id, DROP COLUMN page_candidates');
  const hold = (slug: string, pageId: number) => engine.executeRaw(
    `INSERT INTO write_gate_holds (kind, source_id, slug, fingerprint, detector_version, tier, payload)
     VALUES ('take', $1, $2, $2, 2, 'external_untrusted', jsonb_build_object('page_id', $3::integer))`,
    [source.sourceId, slug, pageId]);
  await hold(original.slug, original.id);
  await hold(moved.slug, moved.id);
  await hold('notes/no-history', payload.id);
  expect(await engine.updateSlug(original.slug, 'notes/retired', source)).toBe(1);
  expect(await engine.updateSlug(moved.slug, 'notes/surviving', source)).toBe(1);
  expect(await engine.softDeletePage('notes/retired', source)).toEqual({ slug: 'notes/retired' });
  // A retired payload page by itself is still valid evidence for a history-free slug.
  expect(await engine.softDeletePage(payload.slug, source)).toEqual({ slug: payload.slug });

  await engine.setConfig('version', '332');
  await runMigrations(engine);

  const holds = await listWriteGateHolds(engine, source);
  expect(Object.fromEntries(holds.map(h => [h.slug, [h.page_id, h.page_candidates]]))).toEqual({
    [original.slug]: [null, [original.id]],
    [moved.slug]: [moved.id, null],
    'notes/no-history': [payload.id, null],
  });
}, 240_000);
