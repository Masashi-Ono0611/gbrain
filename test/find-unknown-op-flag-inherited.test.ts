import { expect, test } from 'bun:test';
import { findUnknownOpFlag } from '../src/cli/flag-validation.ts';
import { findPagesOperations } from '../src/core/ops/find-pages.ts';

test('find recognizes only declared parameter names', () => {
  const check = (...args: string[]) => findUnknownOpFlag(findPagesOperations[0]!, ['acme', ...args]);
  expect(check('--type', 'note')).toBeNull();
  expect(check('--unknown-option')).toBe('--unknown-option');
  expect(check('--constructor')).toBe('--constructor');
  expect(check('--constructor', '--unknown-option')).toBe('--constructor');
});
