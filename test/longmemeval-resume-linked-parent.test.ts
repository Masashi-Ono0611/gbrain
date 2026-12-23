import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runEvalLongMemEval } from '../src/commands/eval-longmemeval.ts';
import { sameOutputFile } from '../src/eval/longmemeval/emit.ts';

let dir: string;
let top: string;
let nested: string;
let throughLink: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lme-resume-'));
  const child = join(dir, 'actual', 'child');
  mkdirSync(child, { recursive: true });
  symlinkSync(child, join(dir, 'linked'), 'dir');
  top = join(dir, 'rows.jsonl');
  nested = join(dir, 'actual', 'rows.jsonl');
  // Keep the parent step intact for the filesystem to traverse.
  throughLink = join(dir, 'linked') + '/../rows.jsonl';
});

afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

test.each([true, false])('file identity follows the link before the parent step (files exist: %s)', (exist) => {
  if (exist) {
    writeFileSync(top, '');
    writeFileSync(nested, '');
  }
  expect(sameOutputFile(top, throughLink)).toBe(false);
  expect(sameOutputFile(nested, throughLink)).toBe(true);
});

test.each(['copy', 'compact'])('completed resume rows reach the linked output during %s', async (mode) => {
  const dataset = join(import.meta.dir, 'fixtures', 'longmemeval-mini.jsonl');
  const question = JSON.parse(readFileSync(dataset, 'utf8').split('\n')[0]);
  const row = { question_id: question.question_id, retrieval_only: true };
  const line = JSON.stringify(row) + '\n';
  const inPlace = mode === 'compact';
  const original = inPlace ? '' : line;
  writeFileSync(top, original);
  writeFileSync(nested, inPlace ? line + line : '');

  await expect(runEvalLongMemEval([
    dataset, '--keyword-only', '--no-trajectory', '--no-embed-cache', '--by-type', '--top-k', '5',
    '--retrieval-only', '--limit', '1', '--resume-from', inPlace ? nested : top, '--output', throughLink,
  ], { exitOnError: false })).resolves.toBeUndefined();

  const rows = readFileSync(nested, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  expect(rows.map(r => r.kind ?? r.question_id)).toEqual([question.question_id, 'by_type_summary']);
  expect(rows[0]).toEqual(row);
  expect(readFileSync(top, 'utf8')).toBe(original);
});
