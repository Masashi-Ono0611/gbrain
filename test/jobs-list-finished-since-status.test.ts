import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import { runJobs } from '../src/commands/jobs.ts';
import * as config from '../src/core/config.ts';
import * as mcp from '../src/core/mcp-client.ts';
import { PGLiteEngine } from '../src/core/pglite-engine.ts';
import { emptyHome, withEnv } from './helpers/with-env.ts';

const since = '2025-05-01T00:00:00Z';
let engine: PGLiteEngine;

beforeAll(async () => {
  engine = new PGLiteEngine();
  await engine.connect({ database_url: '' });
  await engine.initSchema();
  await engine.executeRaw(`
    INSERT INTO minion_jobs (submission_authority, name, status, finished_at) VALUES
      ('{}', 'lint', 'completed', '2025-05-01T12:00:00Z'),
      ('{}', 'lint', 'failed',    '2025-05-01T13:00:00Z')`);
});

afterAll(async () => { await engine.disconnect(); });

async function firstPage(db: PGLiteEngine | null, ...filters: string[]) {
  const log = spyOn(console, 'log').mockImplementation(() => {});
  try {
    await withEnv({ GBRAIN_HOME: emptyHome(), GBRAIN_DATABASE_URL: undefined, DATABASE_URL: undefined },
      () => runJobs(db, ['list', '--finished-since', since, '--limit', '1', '--json', ...filters]));
    const page: { jobs: { status: string }[] } = JSON.parse(log.mock.calls[0][0]);
    return page.jobs.map(job => job.status);
  } finally {
    log.mockRestore();
  }
}

test('the first finished-since page filters by status before taking the limit', async () => {
  expect(await firstPage(engine)).toEqual(['completed']);
  expect(await firstPage(engine, '--status', 'failed')).toEqual(['failed']);
  expect(await firstPage(engine, '--status', 'dead')).toEqual([]);
});

test('the thin client sends the same filters to list_jobs', async () => {
  const cfg = spyOn(config, 'loadConfig').mockReturnValue({
    engine: 'pglite',
    remote_mcp: { mcp_url: 'urn:test:mcp', issuer_url: 'urn:test:issuer', oauth_client_id: 'fixture' },
  });
  const call = spyOn(mcp, 'callRemoteTool').mockResolvedValue({
    content: [{ type: 'text', text: JSON.stringify({ jobs: [], next_cursor: '0:0' }) }],
  });
  try {
    await firstPage(null, '--status', 'failed', '--queue', 'default');
    const [, tool, args] = call.mock.calls[0];
    expect(tool).toBe('list_jobs');
    expect(args).toEqual({ finished_since: since, status: 'failed', queue: 'default', limit: 1 });
  } finally {
    call.mockRestore();
    cfg.mockRestore();
  }
});
