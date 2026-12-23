import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { APICallError } from 'ai';
import { classifyGlobalLlmError, createGlobalLlmHaltTracker, normalizeAIError } from '../../src/core/ai/errors.ts';
import { MAX_CONCEPT_ATTEMPTS } from '../../src/core/cycle/concept-retry-bound.ts';
import { runPhaseSynthesizeConcepts } from '../../src/core/cycle/synthesize-concepts.ts';
import { FactsExtractionError } from '../../src/core/facts/extract.ts';
import { _resetLlmHaltCooldownsForTests, withFactsAbsorbHaltCooldown } from '../../src/core/minions/llm-halt-cooldown.ts';
import { RateLeaseUnavailableError } from '../../src/core/minions/rate-leases.ts';
import type { MinionJobContext } from '../../src/core/minions/types.ts';
import { PGLiteEngine } from '../../src/core/pglite-engine.ts';

const monthlyLimit = 'You have reached your specified API usage limits.';
const model = 'anthropic:claude-sonnet-4-6';

function refusal(statusCode: number, message: string, fields: { type?: string; code?: string } = {}) {
  return normalizeAIError(new APICallError({
    statusCode, message, url: '', requestBodyValues: {}, isRetryable: statusCode === 429,
    responseBody: JSON.stringify({ error: { message, ...fields } }),
  }));
}

describe('account-wide usage limits', () => {
  test.each([
    ['account limit', refusal(400, monthlyLimit)],
    ['workspace limit', refusal(400, 'You have reached your specified workspace API usage limits.')],
    ['monthly tier limit', refusal(429, 'You have reached your API usage limits: your organization has crossed its monthly API usage threshold.')],
    ['organization spend limit', refusal(400, 'Access blocked.', { type: 'invalid_request_error', code: 'blocked_api_access' })],
    ['exhausted balance', refusal(429, 'Insufficient balance.', { type: 'exceeded_current_quota_error' })],
  ] as const)('%s halts the phase on the first refusal', (_label, error) => {
    expect(createGlobalLlmHaltTracker().observe(error)).toBe('halt-billing');
  });

  test('request errors and burst limits keep their classifications', () => {
    expect(classifyGlobalLlmError(refusal(400, 'Invalid content.', { type: 'invalid_request_error' }))).toBeNull();
    expect(classifyGlobalLlmError(refusal(400, 'Invalid content.\n--- raw ---\n' + monthlyLimit))).toBeNull();
    expect(classifyGlobalLlmError(refusal(429, 'Too many requests.'))).toBe('rate_limit');
    expect(classifyGlobalLlmError(refusal(400, 'Your credit balance is too low.'))).toBe('billing');
  });
});

describe('facts queue', () => {
  afterEach(_resetLlmHaltCooldownsForTests);

  test('a second job for the same provider defers without attempting extraction', async () => {
    const error = new FactsExtractionError('provider_error', model, refusal(400, monthlyLimit));
    let calls = 0;
    const run = withFactsAbsorbHaltCooldown(async () => {
      calls++;
      throw error;
    });
    const signal = new AbortController().signal;
    const job = (id: number): MinionJobContext => ({
      id, name: 'facts-absorb', data: { model }, attempts_made: 0, idempotency_key: null,
      signal, shutdownSignal: signal, deadlineAtMs: null,
      updateProgress: async () => {}, updateTokens: async () => {}, log: async () => {},
      isActive: async () => true, readInbox: async () => [],
    });
    expect(await run(job(1)).catch(err => err)).toBe(error);
    expect(await run(job(2)).catch(err => err)).toBeInstanceOf(RateLeaseUnavailableError);
    expect(calls).toBe(1);
  });
});

describe('concept synthesis', () => {
  let engine: PGLiteEngine;
  beforeAll(async () => {
    engine = new PGLiteEngine();
    await engine.connect({});
    await engine.initSchema();
    await engine.setConfig('models.dream.synthesize', model);
  }, 60000);
  afterAll(async () => { await engine.disconnect(); });

  test('unchanged atoms can be synthesized after the account regains access', async () => {
    const atoms = Array.from({ length: 5 }, (_, i) => ({
      slug: `atoms/tide-${i}`, title: `Tide ${i}`, body: `Tide observation ${i}`, concept_refs: ['tides'],
    }));
    const options = { sourceId: 'default', _atoms: atoms };
    for (let i = 0; i < MAX_CONCEPT_ATTEMPTS; i++) {
      await runPhaseSynthesizeConcepts(engine, {
        ...options, _chat: async () => { throw refusal(400, monthlyLimit); },
      });
    }
    const text = 'The tide observations form a cycle.';
    await runPhaseSynthesizeConcepts(engine, {
      ...options,
      _chat: async () => ({
        text, blocks: [{ type: 'text', text }], stopReason: 'end', model, providerId: 'anthropic',
        usage: { input_tokens: 10, output_tokens: 8, cache_read_tokens: 0, cache_creation_tokens: 0 },
      }),
    });
    const page = await engine.getPage('concepts/tides', { sourceId: 'default' });
    expect(page?.frontmatter.synthesis_mode).toBe('llm');
    expect(page?.compiled_truth).toContain(text);
  });
});
