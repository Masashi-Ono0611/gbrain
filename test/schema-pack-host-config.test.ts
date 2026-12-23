import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from './helpers/cli-spawn.ts';

let home: string;
let mount: string;
let configPath: string;
const initialConfig = JSON.stringify({ engine: 'pglite', schema_pack: 'gbrain-recommended' });

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'schema-pack-routing-'));
  mount = join(home, 'team');
  const configDir = join(home, '.gbrain');
  mkdirSync(configDir);
  mkdirSync(mount);
  configPath = join(configDir, 'config.json');
  writeFileSync(configPath, initialConfig);
  writeFileSync(join(configDir, 'mounts.json'), JSON.stringify({
    version: 1,
    mounts: [{ id: 'team', path: mount, engine: 'pglite', database_path: join(mount, 'brain.pglite') }],
  }));
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

for (const args of [['use', 'gbrain-base'], ['downgrade', '--to', 'gbrain-base']]) {
  test(`schema ${args[0]} protects the host config under explicit and ambient mount selection`, async () => {
    for (const [cwd, routing] of [[home, ['--brain', 'team']], [mount, []]] as const) {
      const result = await runCli([...routing, 'schema', ...args], { home, cwd });
      expect(readFileSync(configPath, 'utf8')).toBe(initialConfig);
      expect(result.exitCode).toBe(2);
      expect(result.stderr).toContain('config set schema_pack');
    }

    const host = await runCli(['--brain', 'host', 'schema', ...args], { home, cwd: mount });
    expect(host.exitCode).toBe(0);
    expect(JSON.parse(readFileSync(configPath, 'utf8')).schema_pack).toBe('gbrain-base');
  });
}
