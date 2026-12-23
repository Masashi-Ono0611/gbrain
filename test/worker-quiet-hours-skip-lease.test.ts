import { afterAll, beforeAll, expect, test } from 'bun:test';
import { PGLiteEngine } from '../src/core/pglite-engine.ts';
import { DEFAULT_STALL_RECLAIM_GRACE_MS } from '../src/core/minions/queue.ts';
import { MinionWorker } from '../src/core/minions/worker.ts';

let engine: PGLiteEngine;
beforeAll(async () => {
  engine = new PGLiteEngine();
  await engine.connect({});
  await engine.initSchema();
});
afterAll(async () => { await engine.disconnect(); });

test.each(['cascade', 'fallback'])('quiet-hours skip respects the active claim during %s cancellation', async path => {
  const worker = new MinionWorker(engine, { concurrency: 1 });
  const queue = worker['queue'];
  const parent = await queue.add('aggregator', {});
  const job = await queue.add('quiet-hours-probe', {}, { parent_job_id: parent.id, max_stalled: 2 });
  const claim = (token: string) => queue.claim(token, 30_000, 'default', [job.name]);

  const first = await claim('first-claim');
  expect(first?.id).toBe(job.id);
  await engine.executeRaw("UPDATE minion_jobs SET lock_until = now() - interval '2 minutes' WHERE id = $1", [job.id]);
  const { requeued } = await queue.handleStalled(DEFAULT_STALL_RECLAIM_GRACE_MS);
  expect(requeued.map(row => row.id)).toEqual([job.id]);
  const replacement = await claim('replacement-claim');
  expect(replacement?.id).toBe(job.id);
  expect(replacement?.lock_until).toBeInstanceOf(Date);

  if (path === 'fallback') queue.cancelJob = async () => { throw new Error('cancel interrupted'); };
  await worker['handleQuietHoursDefer'](first!, 'first-claim', 'skip');
  expect(await queue.getJob(job.id)).toMatchObject({
    status: 'active', lock_token: 'replacement-claim', lock_until: replacement!.lock_until,
  });
  expect((await queue.getJob(parent.id))?.status).toBe('waiting-children');

  await worker['handleQuietHoursDefer'](replacement!, 'replacement-claim', 'skip');
  expect(await queue.getJob(job.id)).toMatchObject({ status: 'cancelled', lock_token: null, lock_until: null });
  if (path === 'cascade') expect((await queue.getJob(parent.id))?.status).toBe('waiting');
  else expect((await queue.getJob(job.id))?.error_text).toBe('skipped_quiet_hours');
});
