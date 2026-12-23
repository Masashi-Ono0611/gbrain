import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test.each([
  { mode: 'HTML', args: [], output: 'page.html', content: '<title>Test</title>' },
  { mode: 'encrypted HTML', args: ['--password', 'example'], output: 'page.html', content: 'id="pw-form"' },
  { mode: 'Markdown', args: ['--markdown'], output: 'page.shared.md', content: '# Test\n\nBody.\n' },
])('publish writes $mode in the current directory without --out', ({ args, output, content }) => {
  const dir = mkdtempSync(join(tmpdir(), 'publish-cwd-'));
  try {
    writeFileSync(join(dir, 'page.md'), '# Test\n\nBody.\n');
    // Reproduce Windows Bun's mkdir failure in the child only.
    const preload = join(dir, 'windows-mkdir.cjs');
    writeFileSync(preload, `
      const fs = require('node:fs');
      const mkdir = fs.mkdirSync;
      fs.mkdirSync = (path, options) => {
        if (path === '.' && options?.recursive) {
          throw Object.assign(new Error("EEXIST: file already exists, mkdir '.'"), { code: 'EEXIST' });
        }
        return mkdir(path, options);
      };
    `);
    const cli = join(import.meta.dir, '..', 'src', 'cli.ts');
    const result = spawnSync(process.execPath, ['--preload', preload, cli, 'publish', 'page.md', ...args], {
      cwd: dir, env: { GBRAIN_HOME: dir, HOME: dir }, encoding: 'utf8',
    });
    expect(result.status).toBe(0);
    expect(readFileSync(join(dir, output), 'utf8')).toContain(content);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
