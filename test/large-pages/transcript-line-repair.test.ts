import { afterAll, beforeAll, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { runMaintenanceSweep } from '../../src/core/sweep.ts';
import { openAppendBrain, type AppendBrain } from '../helpers/append-brain.ts';

let brain: AppendBrain;
beforeAll(async () => { brain = await openAppendBrain('pglite'); }, 120_000);
afterAll(async () => { await brain.close(); });

test('a revision-pinned replacement can split an oversized transcript line with no stored timeline rows', async () => {
  const slug = 'notes/session';
  const header = '---\ntitle: Session\ntype: transcript\n---\n\n';
  const lineBytes = 9_788_808;
  const bodyBytes = 10_638_452;
  const sentence = 'The discussion continued. ';
  const boundary = (i: number) => Math.floor(lineBytes * i / 15);
  const parts = Array.from({ length: 15 }, (_, i) =>
    `Turn ${i + 1}. `.padEnd(boundary(i + 1) - boundary(i) - 1, sentence) + '.');
  const line = parts.join('');
  const tail = '\n\n'.padEnd(bodyBytes - lineBytes - 1, sentence.repeat(40) + '\n\n') + '.';
  await brain.seed(slug, header + line + tail);
  const { body: before } = await brain.call('get_page', { slug, body: 'none' }, { remote: true });
  expect(before.size.total_bytes).toBe(bodyBytes);

  const start = Date.now();
  const sweep = () => runMaintenanceSweep(brain.engine, { sourceId: 'default', corpus: false, now: () => start });
  expect((await sweep()).skipped).toContainEqual({ reason: 'links_timeline_error', count: 1 });

  const repaired = parts.join('\n') + tail;
  const request_id = randomUUID();
  const { body: write } = await brain.call('put_page', {
    slug, expected_revision: before.revision, request_id, content: header + repaired, wait_ms: 30_000,
  }, { remote: true });
  let receipt = write;
  if (write.error === 'write_pending') {
    for (let i = 0; i < 120; i++) {
      receipt = (await brain.call('get_write_request', { request_id }, { remote: true })).body;
      if (receipt.state !== 'queued' && receipt.state !== 'running') break;
      await Bun.sleep(250);
    }
  }
  expect(receipt.error ?? receipt.state).toBe('committed');
  expect((await brain.body(slug)).truth === repaired).toBe(true);
  expect((await sweep()).skipped).toEqual([]);
  const [page] = await brain.engine.executeRaw<{ swept: boolean }>(
    'SELECT links_extracted_at >= updated_at AS swept FROM pages WHERE source_id=$1 AND slug=$2', ['default', slug]);
  expect(page?.swept).toBe(true);
}, 180_000);
