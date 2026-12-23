import { afterEach, expect, test } from 'bun:test';
import { basename, join } from 'node:path';
import { runMcpExpose, type McpExposeDeps } from '../src/commands/mcp-expose.ts';
import { readExposeReceipt, receiptPath } from '../src/core/serve-service.ts';
import type { CommandRunner } from '../src/core/tailscale.ts';
import { createSetupFixture } from './helpers/setup-fixture.ts';

const fixture = createSetupFixture();
afterEach(fixture.cleanup);

test('a loopback-only receipt cannot move another brain’s Tailscale route', async () => {
  const home = fixture.tempDir('gbrain-expose-');
  const dnsName = basename(home).toLowerCase();
  const published: number[] = [];
  const run: CommandRunner = async ([binary, command, action, port]) => {
    if (binary !== 'tailscale') throw new Error('unexpected command');
    let stdout = '';
    if (command === 'status') {
      stdout = JSON.stringify({ BackendState: 'Running', Self: { DNSName: dnsName }, CertDomains: [dnsName] });
    } else if (command === 'serve' && action === 'status') {
      const active = published.at(-1);
      const Web = active ? { [`${dnsName}:443`]: { Handlers: { '/': { Proxy: `http://127.0.0.1:${active}` } } } } : {};
      stdout = JSON.stringify({ Web });
    } else if (command === 'serve' && action === '--bg') {
      published.push(Number(port));
    } else {
      throw new Error('unexpected Tailscale command');
    }
    return { status: 0, stdout, stderr: '' };
  };

  function brain(name: string) {
    const root = join(home, name);
    const serveDir = join(root, '.gbrain', 'serve');
    const deps: McpExposeDeps = {
      home, serveDir, env: { GBRAIN_HOME: root }, gbrainEnvFile: join(root, '.gbrain', 'env'),
      user: '', platform: 'linux', executionEnv: 'local', loadConfig: () => null,
      run, which: name => name === 'tailscale' ? name : null, fileExists: () => false,
      tcpProbe: async () => true, fetch: async () => ({ ok: true, status: 200 }),
      lookup: async () => {}, mutedNotices: () => new Set(), isTTY: false, stderr: () => {},
    };
    return {
      receipt: () => readExposeReceipt(receiptPath(serveDir)),
      expose: async (...args: string[]) => {
        const output: string[] = [];
        const code = await runMcpExpose(['--no-service', '--yes', '--json', ...args], {
          ...deps, stdout: line => output.push(line),
        });
        expect(output).toHaveLength(1);
        return { code, reason: JSON.parse(output[0]).reason };
      },
    };
  }

  const local = brain('local');
  const owner = brain('published');
  expect((await local.expose('--no-tailscale', '--port', '3131')).code).toBe(0);
  const localReceipt = local.receipt();
  expect(localReceipt?.tailscale).toMatchObject({ binary: null, dns_name: null });
  expect((await owner.expose('--port', '3131')).code).toBe(0);

  expect(await local.expose('--port', '3132')).toEqual({ code: 1, reason: 'foreign_serve_config' });
  expect(published).toEqual([3131]);
  expect(local.receipt()).toEqual(localReceipt);

  expect((await owner.expose('--port', '3132')).code).toBe(0);
  expect(published).toEqual([3131, 3132]);
});
