import { expect, test } from 'bun:test';
import { listOverwriteCandidates } from '../src/core/engine-sql/doctor-persistence.ts';
import { compactReceipt } from '../src/core/persistence/journal.ts';
import type { WriteRequest } from '../src/core/persistence/model.ts';
import { scanOverwrittenEdits } from '../src/core/persistence/overwritten-edits.ts';
import { performManagedSync } from '../src/core/persistence/sync-run.ts';
import { resolveRepairScope } from '../src/core/repair/core.ts';
import { repairRunner } from '../src/core/repair/registry.ts';
import { managedBrain, settleManagedGitEffects } from './helpers/managed-brain.ts';
import { commitFile, git, page } from './helpers/worktree-refresh-fixture.ts';

const slug = 'docs/guide';
const path = `${slug}.md`;
const sync = { sourceId: 'default', noPull: true, noEmbed: true, noExtract: true };

test('a sync replacing the committed text imported by rows-behind has no database edit to restore', () =>
  managedBrain(async ({ engine, ctx, root }) => {
    expect((await performManagedSync(engine, sync)).status).toBe('first_sync');

    // Advance the checkpoint without importing the second commit, leaving the page one version behind.
    const head = commitFile(root, path, page('Guide', 'Second edition.'));
    await engine.transaction(async tx => {
      await tx.executeRaw('UPDATE persistence_brain SET enabled=false WHERE singleton=1');
      await tx.executeRaw('UPDATE sources SET last_commit=$1 WHERE id=$2', [head, sync.sourceId]);
      await tx.executeRaw('UPDATE persistence_brain SET enabled=true WHERE singleton=1');
    });

    const scope = await resolveRepairScope(engine, sync.sourceId);
    const options = { explicit: true, sourceFlag: sync.sourceId };
    const previewer = await repairRunner(engine, { apply: false, noEmbed: true, logger: ctx.logger });
    const preview = await previewer.run('rows-behind', scope, options);
    const writer = await repairRunner(engine, { apply: true, noEmbed: true, logger: ctx.logger });
    const applied = await writer.run('rows-behind', scope, { ...options, expect: preview.preview_hash });
    expect(applied.outcome_items?.map(item => item.outcome)).toEqual(['reimported']);
    await settleManagedGitEffects(engine);

    commitFile(root, path, page('Guide', 'Third edition.'));
    expect((await performManagedSync(engine, sync)).status).toBe('synced');
    expect((await engine.getPage(slug, { sourceId: sync.sourceId }))?.compiled_truth).toContain('Third edition.');
    const checkHistory = async () => {
      expect((await scanOverwrittenEdits(engine, sync.sourceId)).edits).toEqual([]);
      expect(await listOverwriteCandidates(engine.executeRaw.bind(engine), sync.sourceId, 10, [slug])).toEqual([]);
    };
    await checkHistory();

    const [receipt] = await engine.executeRaw<WriteRequest>(
      'SELECT id, principal_kind, principal_id FROM persistence_requests WHERE source_id=$1 AND request_id=$2',
      [sync.sourceId, applied.outcome_items?.[0]?.detail?.request_id]);
    expect(await compactReceipt(engine, receipt!)).toHaveProperty('freed_bytes');
    await checkHistory();
  }, { setup({ root }) {
    git(root, 'init', '-q');
    commitFile(root, path, page('Guide', 'First edition.'));
  } }), 240_000);
