/**
 * #6333 shadow counter, shared by both fact writers. The unmanaged backstop
 * counts `would_dedup_same_page` inline (its candidate loop already holds the
 * ranked candidates); the managed preparer (`facts-prepare.ts`) scores its
 * candidate through `decideSingleFact`, which exposes a candidate only on a
 * duplicate verdict, so the mirror re-reads the bounded candidate set here.
 * The counter measures; it never drops a fact (see capture-dedup.ts).
 */
import type { BrainEngine, FactAttribution, FactVisibility } from '../engine.ts';
import { cosineSimilarity } from './classify.ts';
import { listSupersessionCandidates } from './single-prepare.ts';
import { wouldDedupSamePage } from './capture-dedup.ts';
import { readDedupVetoMode, type DedupVetoMode, type DedupVetoResult } from './idf-veto.ts';

export interface SamePageShadowFact {
  entity_slug: string | null;
  fact: string;
  visibility: FactVisibility;
  source: string;
  source_session?: string | null;
  embedding_model?: string | null;
  attributed_to?: FactAttribution | null;
}

/**
 * The nearest candidate in the entity's live candidate set that qualifies
 * as a same-page rewording, or null when none qualifies.
 * The candidate pool and the visibility/expiry filters match
 * `decideSingleFact`'s cosine pass; the fence-page check it adds is for
 * supersession and does not apply to a measurement.
 */
export async function samePageRewording(
  engine: BrainEngine,
  sourceId: string,
  fact: SamePageShadowFact,
  embedding: Float32Array | null,
  opts?: { vetoMode?: DedupVetoMode; onVeto?: (result: DedupVetoResult) => void },
): Promise<{ id: number; score: number } | null> {
  if (!embedding || !fact.entity_slug || !fact.source_session) return null;
  const candidates = await listSupersessionCandidates(engine, sourceId, fact.entity_slug, fact.fact, embedding, fact.embedding_model, undefined, fact.attributed_to ?? null, { excludeMemberPages: true });
  const scored: Array<{ row: typeof candidates[number]; score: number }> = [];
  for (const row of candidates) {
    if (!row.embedding || row.expired_at || row.visibility !== fact.visibility) continue;
    scored.push({ row, score: cosineSimilarity(embedding, row.embedding) });
  }
  if (!scored.length) return null;
  scored.sort((a, b) => b.score - a.score);
  const mode = opts?.vetoMode ?? await readDedupVetoMode(engine);
  const ctx = { source: fact.source, sessionId: fact.source_session, visibility: fact.visibility };
  for (const { row, score } of scored) {
    if (wouldDedupSamePage(ctx, row, score, fact.fact, { mode, onVeto: opts?.onVeto })) return { id: row.id, score };
  }
  return null;
}

/** The one stderr spelling of a counted rewording; the evidence line the measurement collects. */
export function warnSamePageShadow(sessionId: string | null, matchedId: number, score: number): void {
  // eslint-disable-next-line no-console
  console.warn(`[facts-backstop] #6333 shadow: new fact in session ${sessionId} rewords fact ${matchedId} (cosine ${score.toFixed(3)}); both kept`);
}
