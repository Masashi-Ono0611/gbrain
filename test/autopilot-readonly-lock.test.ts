import { expect, test } from 'bun:test';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCli } from './helpers/cli-spawn.ts';
import { emptyHome } from './helpers/with-env.ts';

test.each(['EROFS', 'EACCES', 'ENOSPC'])('autopilot only starts without a lock on a read-only mount: %s', async (code) => {
  const home = emptyHome();
  const lock = join(home, '.gbrain', 'autopilot.lock');
  const env = {
    HOME: home, GBRAIN_HOME: home, TMPDIR: home, PATH: '',
    GBRAIN_SKIP_STARTUP_HOOKS: '1', GBRAIN_DISABLE_UPDATE_CHECK: '1', GBRAIN_MODEL_DISCOVERY: 'off',
  };
  try {
    const init = await runCli(['init', '--pglite', '--no-embedding', '--db-only'], { home, cwd: home, env });
    expect(init.exitCode, init.stderr).toBe(0);

    // A chmod fixture is still writable as root. Inject the error only at
    // the PID write, leaving engine startup and all other filesystem I/O real.
    const preload = join(home, 'readonly-lock.ts');
    writeFileSync(preload, `
      import * as fs from 'node:fs';
      import { spyOn } from 'bun:test';
      const write = fs.writeFileSync;
      spyOn(fs, 'writeFileSync').mockImplementation((path, ...args) => {
        if (path === ${JSON.stringify(lock)}) {
          console.error('Lock write attempted');
          const code = ${JSON.stringify(code)};
          throw Object.assign(new Error(code), { code });
        }
        return write(path, ...args);
      });
    `);
    const cli = join(import.meta.dir, '..', 'src', 'cli.ts');
    const child = Bun.spawn([process.execPath, '--no-env-file', '--preload', preload, cli,
      'autopilot', '--repo', home, '--interval', '1', '--inline'], {
      cwd: home, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
    });
    const stderr = new Response(child.stderr).text();
    let stdout = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 30_000);
    try {
      for await (const chunk of child.stdout) {
        stdout += new TextDecoder().decode(chunk);
        if (stdout.includes('Autopilot starting.')) child.kill('SIGTERM');
      }
      const error = await stderr;
      expect(error).toContain('Lock write attempted');
      if (code === 'EROFS') {
        expect(stdout).toContain('Autopilot starting.');
        expect(error).toContain('starting without a lock');
      } else {
        expect(stdout).not.toContain('Autopilot starting.');
        expect(await child.exited).toBe(1);
      }
      expect(error).toContain(lock);
      expect(error).toContain(code);
      expect(existsSync(lock)).toBe(false);
    } finally {
      clearTimeout(timer);
      child.kill('SIGKILL');
      await child.exited;
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 120_000);
