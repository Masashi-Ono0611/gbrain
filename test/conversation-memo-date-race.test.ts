import { afterAll, beforeAll, expect, test } from 'bun:test';
import { PAID_REEXTRACT, recordReextractMemo } from '../src/core/facts/conversation-memo.ts';
import { regularPageVersionToken, terminalAuditFact } from '../src/core/facts/conversation-window-extract.ts';
import { PGLiteEngine } from '../src/core/pglite-engine.ts';

let engine: PGLiteEngine;

beforeAll(async () => {
  engine = new PGLiteEngine();
  await engine.connect({});
  await engine.initSchema();
}, 60_000);

afterAll(async () => { await engine.disconnect(); });

test('a writer that observed a mismatched date preserves a matching paid attempt', async () => {
  const slug = 'meetings/date-change';
  const sourceId = 'default';
  await engine.putPage(slug, { type: 'note', title: 'Planning', compiled_truth: 'Review the schedule.', timeline: '' }, { sourceId });
  const page = (await engine.getPage(slug, { sourceId }))!;
  const checkpoint = terminalAuditFact(slug, 0, regularPageVersionToken(page));
  await engine.insertFacts([checkpoint], { source_id: sourceId });

  const setDate = (date: string | null) => engine.executeRaw(
    'UPDATE pages SET effective_date = $3 WHERE source_id = $1 AND slug = $2', [sourceId, slug, date]);
  const memos = () => engine.executeRaw(
    'SELECT reason FROM fact_relink_attempts WHERE source_id = $1 AND target_slug = $2 AND tier = $3', [sourceId, slug, PAID_REEXTRACT]);

  await setDate('2026-01-12');
  await recordReextractMemo(engine, sourceId, slug);
  expect(await memos()).toEqual([]);

  const staleWriter = Object.create(engine) as PGLiteEngine;
  staleWriter.executeRaw = async <T>(sql: string, params?: unknown[]): Promise<T[]> => {
    const rows = await engine.executeRaw<T>(sql, params);
    if (params?.includes(checkpoint.source)) {
      // Complete the matching attempt after the first writer read the dated page.
      await setDate(null);
      await recordReextractMemo(engine, sourceId, slug);
      expect(await memos()).toEqual([{ reason: page.content_hash }]);
    }
    return rows;
  };
  await recordReextractMemo(staleWriter, sourceId, slug);
  expect(await memos()).toEqual([{ reason: page.content_hash }]);
});
