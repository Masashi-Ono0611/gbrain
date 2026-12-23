import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test';
import { computeConversationFactsBacklogCheck } from '../src/commands/doctor.ts';
import { detectExcludedCronPage } from '../src/core/facts/conversation-noise-policy.ts';
import { parseExtractCronJobs } from '../src/core/facts/noise-scrubber-config.ts';
import { PGLiteEngine } from '../src/core/pglite-engine.ts';
import { resetPgliteState } from './helpers/reset-pglite.ts';

let engine: PGLiteEngine;
const allowed = 'daily-digest';
const policy = { scrubberMode: 'on' as const, cronPolicy: parseExtractCronJobs(allowed)! };

beforeAll(async () => {
  engine = new PGLiteEngine();
  await engine.connect({});
  await engine.initSchema();
});

afterAll(async () => { await engine.disconnect(); });

beforeEach(async () => {
  await resetPgliteState(engine);
  await engine.setConfig('cycle.conversation_facts_backfill.enabled', 'true');
  await engine.setConfig('facts.agent_noise_scrubber', 'on');
  await engine.setConfig('facts.extract_cron_jobs', allowed);
});

const cronSlug = (label: string) => `conversations/openclaw/2025-01-10/cron-${label}-1234abcd`;
const archive = (cron_job?: string | boolean) => ({ transcript_archive: { harness: 'openclaw', cron_job } });
const other = 'weekly-review';
const ordinary = 'conversations/ordinary';

test.each([
  { reason: 'legacy marker with allowed slug', slug: cronSlug(allowed), frontmatter: archive(true), eligible: true },
  { reason: 'cron-like slug without archive metadata', slug: cronSlug(other), frontmatter: {}, eligible: true },
  { reason: 'missing job name', slug: cronSlug(allowed), frontmatter: archive(), eligible: true },
  { reason: 'blank job name', slug: cronSlug(allowed), frontmatter: archive(' \t\u00a0'), eligible: true },
  { reason: 'explicit disallowed name', slug: cronSlug(allowed), frontmatter: archive(other), eligible: false },
  { reason: 'nonblank name that normalizes to empty', slug: cronSlug(allowed), frontmatter: archive('---'), eligible: false },
  { reason: 'explicit allowed name', slug: cronSlug(other), frontmatter: archive('Daily Digest'), eligible: true },
  { reason: 'disallowed legacy label', slug: cronSlug(other), frontmatter: archive(true), eligible: false },
  { reason: 'unnamed cron page', slug: ordinary, frontmatter: archive(true), eligible: false },
  { reason: 'ordinary page with a false marker', slug: ordinary, frontmatter: archive(false), eligible: true },
])('doctor backlog agrees with extraction for $reason', async ({ slug, frontmatter, eligible }) => {
  await engine.putPage(slug, { type: 'conversation', title: slug, compiled_truth: 'Archived conversation.', timeline: '', frontmatter });
  expect(detectExcludedCronPage({ slug, frontmatter }, policy).excluded).toBe(!eligible);
  const check = await computeConversationFactsBacklogCheck(engine);
  expect(check.details?.backlog).toBe(eligible ? 1 : 0);
});
