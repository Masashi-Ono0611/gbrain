import { expect, test } from 'bun:test';
import { mkdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { performManagedSync } from '../src/core/persistence/sync-run.ts';
import { readGitSourceHolds } from '../src/core/persistence/sync-holds.ts';
import { managedBrain } from './helpers/managed-brain.ts';
import { git, note, OPTS } from './helpers/moving-head-pass.ts';

function setup({ root }: { root: string }): void {
  git(root, 'init', '-q');
  mkdirSync(join(root, 'notes'));
  mkdirSync(join(root, 'archive'));
  writeFileSync(join(root, 'notes/plan.md'), note('Plan', 'Current plan.'));
  writeFileSync(join(root, 'archive/review.md'), note('Review', 'Original review.'));
  git(root, 'add', 'notes', 'archive');
  git(root, 'commit', '-qm', 'seed source');
}

test('managed full sync holds off-cone symlinks and imports off-cone regular files', () => managedBrain(async ({ engine, root }) => {
  const path = 'archive/review.md';
  const page = (slug: string) => engine.getPage(slug, { sourceId: OPTS.sourceId });
  await performManagedSync(engine, OPTS);
  expect((await page('archive/review'))?.compiled_truth).toContain('Original review.');

  unlinkSync(join(root, path));
  symlinkSync('../notes/plan.md', join(root, path));
  symlinkSync('../notes/plan.md', join(root, 'archive/new.md'));
  // The regular file and links share a Git blob. Only their tree modes distinguish them.
  writeFileSync(join(root, 'archive/other.md'), '../notes/plan.md');
  git(root, 'add', 'archive');
  git(root, 'commit', '-qm', 'replace review and add note');
  git(root, 'sparse-checkout', 'set', '--cone', 'notes');
  expect(git(root, 'ls-files', '-v', '--', path)).toBe(`S ${path}`);

  const result = await performManagedSync(engine, { ...OPTS, full: true }).catch(String);
  expect(result).toMatchObject({ deleted: 0 });
  expect((await page('archive/review'))?.compiled_truth).toContain('Original review.');
  expect((await page('archive/other'))?.compiled_truth).toBe('../notes/plan.md');
  expect(await page('archive/new')).toBeNull();
  const [source] = await readGitSourceHolds(engine, { sourceIds: [OPTS.sourceId] });
  expect(source?.holds).toContainEqual(expect.objectContaining({ path, code: 'file_unreadable' }));
  expect(source?.holds).toContainEqual(expect.objectContaining({ path: 'archive/new.md', code: 'file_unreadable' }));

  git(root, 'sparse-checkout', 'disable');
  for (const repaired of [path, 'archive/new.md']) {
    unlinkSync(join(root, repaired));
    writeFileSync(join(root, repaired), note('Restored', 'Replacement note.'));
  }
  git(root, 'add', 'archive');
  git(root, 'commit', '-qm', 'replace links with regular notes');
  await performManagedSync(engine, OPTS);
  for (const slug of ['archive/review', 'archive/new']) expect((await page(slug))?.compiled_truth).toContain('Replacement note.');
  expect((await readGitSourceHolds(engine, { sourceIds: [OPTS.sourceId] }))[0]?.holds ?? []).toEqual([]);
}, { setup }), 120_000);
