import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test';
import { applyAutoLinks, planAutoLinks } from '../src/core/entities/evidence/auto.ts';
import { listCollapses, undoCollapse } from '../src/core/entities/evidence/collapse.ts';
import { importFromContent } from '../src/core/import-file.ts';
import type { OperationContext } from '../src/core/ops/contract.ts';
import { candidateId } from '../src/core/people/candidates.ts';
import { promote, undoPromote } from '../src/core/people/promote.ts';
import { disposePersistenceConsumer } from '../src/core/persistence/service.ts';
import { PGLiteEngine } from '../src/core/pglite-engine.ts';
import { resetPgliteState } from './helpers/reset-pglite.ts';

const sourceId = 'default';
let engine: PGLiteEngine;

beforeAll(async () => {
  engine = new PGLiteEngine();
  await engine.connect({});
  await engine.initSchema();
}, 120_000);

beforeEach(async () => {
  await disposePersistenceConsumer(engine);
  await resetPgliteState(engine);
});

afterAll(async () => {
  await disposePersistenceConsumer(engine);
  await engine.disconnect();
});

const aliasesOf = async (slug: string) => (await engine.getPage(slug, { sourceId }))?.frontmatter?.aliases;
const matchesAlias = async (slug: string, alias: string) =>
  (await engine.resolveAliases([alias], { sourceId })).get(alias)?.some(page => page.slug === slug) ?? false;

test('promote and undo preserve names from a scalar and claim only the new alias', async () => {
  const into = 'people/design-lead';
  const page = 'conversations/design-review';
  await importFromContent(engine, into,
    '---\ntype: person\ntitle: Design lead\nvisibility: private\naliases: Design Chair, Example Fellow, PhD\n---\n',
    { sourceId, noEmbed: true });
  expect(await matchesAlias(into, 'example fellow')).toBe(true);
  const fact = 'River Example leads the review as Design Chair.';
  await engine.putPage(page, { type: 'conversation', title: 'Design review', compiled_truth: fact }, { sourceId });
  await engine.insertFacts([{ fact, row_num: 1, kind: 'fact', entity_slug: 'river-example', visibility: 'private',
    source: 'cli:extract-conversation-facts', source_markdown_slug: page, confidence: 1, notability: 'high' }], { source_id: sourceId });
  const ctx: OperationContext = { engine, config: { engine: engine.kind }, sourceId, remote: false, dryRun: false,
    logger: { info() {}, warn() {}, error() {} } };
  const opts = { sourceId, into, candidate: candidateId(sourceId, 'river-example'), aliases: ['Design Chair', 'River Example'] };
  const preview = await promote(ctx, { ...opts, dryRun: true });
  expect(preview.status).toBe('would_promote');
  const applied = await promote(ctx, { ...opts, expect: preview.digest });
  expect(applied.page).toBe('aliases_added');
  const written = await aliasesOf(into);
  expect(await matchesAlias(into, 'example fellow')).toBe(true);
  expect(await matchesAlias(into, 'example fellow, phd')).toBe(true);
  expect(await matchesAlias(into, 'phd')).toBe(false);
  const undone = await undoPromote(ctx, applied.receipt_id!);
  expect(undone.page).toBe('aliases_removed');
  expect(await matchesAlias(into, 'example fellow')).toBe(true);
  expect({ added: preview.plan?.aliases, written, restored: await aliasesOf(into) }).toEqual({
    added: ['River Example'],
    written: ['Design Chair', 'Example Fellow, PhD', 'Example Fellow', 'River Example'],
    restored: ['Design Chair', 'Example Fellow, PhD', 'Example Fellow'],
  });
});

const dedupeCases = [
  { kept: 'First Label, Example Group, Inc.', existing: ['First Label', 'Example Group, Inc.', 'Example Group'],
    retired: 'First Label, Second Label, Third Label', added: ['Second Label', 'Third Label'] },
  { kept: 'Only Label', existing: ['Only Label'], retired: ['Spelling, Reversed'], added: ['Spelling, Reversed'] },
  { kept: ['Listed Fellow, PhD'], existing: ['Listed Fellow, PhD'],
    retired: 'Visiting Chair, Jr., M.D.', added: ['Visiting Chair, Jr., M.D.', 'Visiting Chair'] },
  { kept: 'Alpha, Co, Beta, IV', existing: ['Alpha', 'Co', 'Beta', 'IV'],
    retired: 'Beta, Gamma, MD', added: ['Gamma', 'MD'] },
];

test.each(dedupeCases)('dedupe preserves $kept through merge and undo', async ({ kept, existing, retired, added }) => {
  await engine.executeRaw('UPDATE persistence_brain SET enabled=false WHERE singleton=1');
  const canonical = 'people/editor';
  const put = (slug: string, aliases: string | string[]) => engine.putPage(slug, {
    type: 'person', title: 'River Example', compiled_truth: 'Editorial notes.',
    frontmatter: { phone: '+1 202 555 0147', aliases },
  }, { sourceId });
  await put(canonical, kept);
  await put('people/second-editor', retired);

  const plan = await planAutoLinks(engine);
  const applied = await applyAutoLinks(engine, plan);
  expect(applied.collapses).toMatchObject([{ status: 'collapsed' }]);
  const written = await aliasesOf(canonical);
  for (const alias of [...existing, ...added]) expect(await matchesAlias(canonical, alias.toLowerCase())).toBe(true);
  const matches = await engine.resolveAliases([added[0]!.toLowerCase()], { sourceId });
  const [record] = await listCollapses(engine);
  expect(await undoCollapse(engine, record!)).toMatchObject({ status: 'undone' });
  for (const alias of existing) expect(await matchesAlias(canonical, alias.toLowerCase())).toBe(true);
  expect({ planned: plan.collapses[0]?.aliases, written, restored: await aliasesOf(canonical) }).toEqual({
    planned: added, written: [...existing, ...added], restored: existing,
  });
  expect(matches.get(added[0]!.toLowerCase())?.map(page => page.slug)).toContain(canonical);
});
