import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateEpisodeQuery } from '../src/core/ops/episodes.ts';
import { runCli } from './helpers/cli-spawn.ts';

function query(since: string, until: string) {
  return validateEpisodeQuery({ remote: false }, { source_id: 'default', project: 'demo', since, until });
}

test('episode query compares the ninth fractional digit after accounting for the offset', () => {
  const earlier = '2026-01-01T23:30:00.0001Z';
  const equal = '2026-01-02T01:30:00.000100000+02:00';
  const later = '2026-01-02T01:30:00.000100001+02:00';

  expect(query(equal, earlier)).toMatchObject({ since: equal, until: earlier });
  expect(query(earlier, later)).toMatchObject({ since: earlier, until: later });
  expect(query(later, '2026-01-01T23:30:00.001Z').since).toBe(later);
  expect(() => query(later, earlier)).toThrow('until must be greater than or equal to since.');
});

test('episodes query returns a parameter error for a range reversed within a millisecond', async () => {
  const home = mkdtempSync(join(tmpdir(), 'episode-range-'));
  try {
    const init = await runCli(['init', '--pglite', '--no-embedding', '--db-only'], { home });
    expect(init.exitCode, init.stderr).toBe(0);
    const result = await runCli([
      'episodes', 'query', '--source', 'default', '--project', 'demo',
      '--since', '2026-01-01T00:00:00.000200Z', '--until', '2026-01-01T00:00:00.000100Z', '--json',
    ], { home });
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({
      code: 'invalid_params', message: 'until must be greater than or equal to since.',
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
