import { describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nativeFileTarget } from '../src/core/persistence/native-file-target.ts';

describe('nativeFileTarget for a delete of an over-long recorded name (#11404)', () => {
  test('an absent over-255-byte file resolves instead of refusing when the caller allows an absent file', () => {
    const root = mkdtempSync(join(tmpdir(), 'gbrain-11404-'));
    try {
      mkdirSync(join(root, 'notes'));
      const target = join(root, 'notes', '漢'.repeat(90) + '.md');
      const run = (options?: { allowAbsent?: boolean }) => {
        try { return { path: nativeFileTarget(root, target, undefined, options) }; }
        catch (error) { return { code: (error as { code?: string }).code }; }
      };
      expect(run()).toEqual({ code: 'invalid_params' });
      expect(run({ allowAbsent: true })).toEqual({ path: target });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
