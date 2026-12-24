import { afterAll, beforeAll, expect, test } from 'bun:test';
import { PAGE_TIMELINE_ENTRIES_FTS_MAX_CHARS } from '../src/core/fts-language.ts';
import { runMigrations } from '../src/core/migrate.ts';
import { PGLiteEngine } from '../src/core/pglite-engine.ts';
import { v124 } from '../src/core/schema-migrations/v124-page-search-vector-drop-compiled-truth.ts';
import { BEYOND_NEEDLE, vectorMatches } from './helpers/diverse-timeline.ts';

let engine: PGLiteEngine;
beforeAll(async () => {
  engine = new PGLiteEngine();
  await engine.connect({});
  await engine.initSchema();
}, 120_000);
afterAll(async () => { await engine.disconnect(); }, 60_000);

test('upgrading rebuilds a legacy vector only when its joined entries exceed the limit', async () => {
  await v124.handler!(engine);
  const term = 'cedar';
  const cap = PAGE_TIMELINE_ENTRIES_FTS_MAX_CHARS;
  // Include both the space before each detail and the space between entries.
  const first = 'été '.repeat(cap / 8);
  for (const [slug, length] of [['at-limit', cap], ['over-limit', cap + 1]] as const) {
    const page = await engine.putPage(slug, { type: 'note', title: term, compiled_truth: '', timeline: '' });
    const detail = BEYOND_NEEDLE.padStart(length - first.length - 3, ' ');
    await engine.executeRaw(
      `INSERT INTO timeline_entries (page_id, date, summary, detail) VALUES
        ($1, DATE '2024-01-01', $2, ''), ($1, DATE '2024-01-02', '', $3)`,
      [page.id, first, detail],
    );
    await engine.executeRaw('UPDATE pages SET timeline = timeline WHERE id = $1', [page.id]);
    expect(await vectorMatches(engine, slug, BEYOND_NEEDLE)).toBe(true);
  }
  const long = await engine.putPage('long-entry', { type: 'note', title: term, compiled_truth: '', timeline: '' });
  await engine.executeRaw(
    `INSERT INTO timeline_entries (page_id, date, summary) VALUES ($1, DATE '2024-01-01', repeat('alpha ', 400000) || $2)`,
    [long.id, BEYOND_NEEDLE],
  );
  await engine.executeRaw('UPDATE pages SET timeline = timeline WHERE id = $1', [long.id]);
  expect(await vectorMatches(engine, 'long-entry', BEYOND_NEEDLE)).toBe(true);
  await engine.setConfig('version', '244');
  await runMigrations(engine);

  expect(await vectorMatches(engine, 'at-limit', BEYOND_NEEDLE)).toBe(true);
  for (const slug of ['long-entry', 'over-limit']) {
    expect(await vectorMatches(engine, slug, term)).toBe(true);
    expect(await vectorMatches(engine, slug, BEYOND_NEEDLE)).toBe(false);
  }
  // The sealed projection uses the page timeline, which is empty here.
  expect(await vectorMatches(engine, 'long-entry', 'alpha')).toBe(false);
}, 120_000);
