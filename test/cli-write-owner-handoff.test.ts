import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { runDeferredPersistenceCommand } from '../src/commands/persistence-delegate.ts';
import { _resetCliExitVerdictForTests, currentExitCode } from '../src/core/cli-force-exit.ts';
import { getCliOptions, setCliOptions } from '../src/core/cli-options.ts';
import { PersistenceIpcTransportError } from '../src/core/persistence/ipc.ts';
import * as localClient from '../src/core/persistence/local-client.ts';
import { LiveServeLockError, PgliteBusyError } from '../src/core/pglite-lock.ts';
import { emptyHome, withEnv } from './helpers/with-env.ts';

const home = emptyHome();
const requestId = '20000000-0000-4000-8000-000000000001';
const forgetArgs = ['42', '--reason', 'correction', '--source', 'example', '--request-id', requestId, '--json'];
const env = {
  GBRAIN_HOME: home, GBRAIN_BRAIN_ID: 'host', GBRAIN_SOURCE: undefined, GBRAIN_ENFORCED_MEMBER: undefined,
  DATABASE_URL: undefined, GBRAIN_DATABASE_URL: undefined,
};

let priorExit: typeof process.exitCode;
beforeEach(() => { priorExit = process.exitCode; _resetCliExitVerdictForTests(); });
afterEach(() => { _resetCliExitVerdictForTests(); process.exitCode = priorExit ?? 0; });
afterAll(() => rmSync(home, { recursive: true, force: true }));

describe('an owner takes the PGLite lock after the first delegation probe', () => {
  const cases = [
    { command: 'takes', args: ['update', 'notes/example', '--row', '1', '--weight', '0.8', '--source-id', 'example', '--request-id', requestId, '--json'], operation: 'takes_update', result: { row_num: 1 } },
    { command: 'takes', args: ['rebuild', 'notes/example', '--source-id', 'example', '--json'], operation: 'takes_rebuild', result: { source_id: 'example', pagesScanned: 1, takesUpserted: 1, warnings: [] } },
    { command: 'forget', args: forgetArgs, operation: 'forget', result: { id: '42', expired: true } },
    { command: 'forget', args: ['--purge', '--status', '--source', 'example', '--request-id', requestId, '--json'], operation: 'purge_fact', result: { state: 'committed', completion: 'complete' } },
  ] as const;

  for (const { command, args, operation, result } of cases) {
    test(operation, async () => {
      let connects = 0;
      const requests: Record<string, unknown>[] = [];
      const delegate = spyOn(localClient, 'maybeDelegateLocalOperation').mockImplementation(async (_op, params) => {
        requests.push({ ...params });
        return connects === 0 ? { handled: false } : { handled: true, result };
      });
      try {
        const outcome = await withEnv(env, () => runDeferredPersistenceCommand(command, [...args], async () => {
          connects++;
          throw new LiveServeLockError('The serve acquired the lock during connect.');
        })).then(() => currentExitCode(), error => error);
        expect(outcome).toBe(0);
        expect(connects).toBe(1);
        expect(requests).toHaveLength(2);
        expect(requests[1]).toEqual(requests[0]);
        expect(requests[1].request_id).toEqual(operation === 'takes_rebuild' ? expect.any(String) : requestId);
        expect(delegate.mock.calls[1][0]).toBe(operation);
        expect(delegate.mock.calls[1][3]?.source).toBe('example');
      } finally { delegate.mockRestore(); }
    });
  }

  test.each([
    { error: new PgliteBusyError('Another command has the lock.'), probes: 1 },
    { error: new LiveServeLockError('The serve stopped before handoff.'), probes: 2 },
  ])('preserves the connect error when no owner can handle it ($probes probes)', async ({ error, probes }) => {
    const delegate = spyOn(localClient, 'maybeDelegateLocalOperation').mockResolvedValue({ handled: false });
    try {
      const outcome = await withEnv(env, () => runDeferredPersistenceCommand('forget', forgetArgs, async () => {
        throw error;
      })).catch(cause => cause);
      expect(outcome).toBe(error);
      expect(delegate).toHaveBeenCalledTimes(probes);
    } finally { delegate.mockRestore(); }
  });

  test.each(['preview', 'member'])('%s keeps the original lock refusal', async mode => {
    const lock = new LiveServeLockError('The serve has the lock.');
    const cli = getCliOptions();
    const delegate = spyOn(localClient, 'maybeDelegateLocalOperation').mockResolvedValue({ handled: false });
    try {
      if (mode === 'preview') setCliOptions({ ...cli, as: 'example' });
      const outcome = await withEnv({ ...env, GBRAIN_ENFORCED_MEMBER: mode === 'member' ? 'example' : undefined },
        () => runDeferredPersistenceCommand('forget', forgetArgs, async () => { throw lock; })).catch(error => error);
      expect(outcome).toBe(lock);
      expect(delegate).toHaveBeenCalledTimes(1);
    } finally { delegate.mockRestore(); setCliOptions(cli); }
  });

  test('an ambiguous owner response never opens an engine or repeats the submission', async () => {
    let connects = 0;
    const delegate = spyOn(localClient, 'maybeDelegateLocalOperation').mockRejectedValue(new PersistenceIpcTransportError(true, requestId));
    try {
      await withEnv(env, () => runDeferredPersistenceCommand('forget', forgetArgs, async () => {
        connects++;
        throw new Error('Unexpected connection');
      }));
      expect(currentExitCode()).not.toBe(0);
      expect(connects).toBe(0);
      expect(delegate).toHaveBeenCalledTimes(1);
    } finally { delegate.mockRestore(); }
  });
});
