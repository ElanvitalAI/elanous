import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { acquireLockAsync } from '../../storage/file-lock.js';
import type { GoalContract } from '../goal-contract/index.js';
import { proofKey, sceneRef, type SettlementEvidence } from '../goal-contract/settled.js';
import type { BoardJudgmentInput, SplitJudgment } from './index.js';
import { TickBudgetExpired } from '../tick-clock/index.js';
import { sceneModule, type SceneSourceAt } from './sim-evidence-scenes.js';
import { sceneCheckLines } from './scene-check-line.js';

export interface SceneRowReviewOptions {
  /** The signing pass may inspect durable answers, but must not ask the reader. */
  readonly keptOnly?: boolean;
  /** Called for each row without a kept answer. */
  readonly onMissing?: (id: string, text: string, scene: string) => void;
}

/** Row and exact source bytes are the identity: moving a head alone does not make the same question new. */
export async function reviewSceneRows(contract: GoalContract, evidence: SettlementEvidence, heads: readonly { pr: number; head: string | null }[],
  read: SceneSourceAt | undefined, judge: ((input: BoardJudgmentInput) => Promise<SplitJudgment>) | undefined,
  cache: Record<string, string>, cellId: string, checkpoint?: () => void, cacheRoot?: string, mainHead?: string | null,
  records?: (id: string, text: string, scene: string) => string | undefined,
  answers?: Record<string, string>, undoEvidence?: (id: string, text: string, scene: string) => string | { readonly text: string; readonly seal?: string } | undefined,
  options: SceneRowReviewOptions = {}): Promise<ReadonlySet<string>> {
  const passed = new Set<string>();
  const rows = [...contract.core.map(r => ({ id: r.id, text: r.claim, proof: r.proof })),
    ...contract.edges.map(r => ({ id: r.id, text: r.case, proof: r.proof })),
    ...(contract.universe ?? []).map(r => ({ id: r.id, text: `${r.universe}: ${r.event}`, proof: r.proof }))];
  for (const row of rows) {
    if (evidence.followUpRows?.has(row.id)) { if (answers) answers[row.id] = 'left to a follow-up: other cells have the same row'; continue; }
    const ref = sceneRef(row.proof);
    if (!ref || !evidence.passedProofs.has(proofKey(row.proof))) continue;
    const time = records?.(row.id, row.text, ref);
    if (time) { passed.add(row.id); if (answers) answers[row.id] = `by record ${time}`; continue; }
    const lost = (why: string) => { if (answers) answers[row.id] = why; };
    if (!read) { lost('scene text not readable at the landed heads'); continue; }
    if (!judge) { lost('reader not trusted'); continue; }
    const [world, scene] = ref.split('/'), module = sceneModule(world, scene ?? '');
    if (!module || !heads.length || heads.some(h => !h.head)) { lost('scene text not readable at the landed heads'); continue; }
    let sources: (string | null)[];
    try { sources = heads.map(h => read(h.head!, module, h.pr)); } catch { lost('scene text not readable at the landed heads'); continue; }
    const unique = [...new Set(sources.filter((s): s is string => typeof s === 'string'))];
    // A head without the scene (null: a product pull request that landed before its scene) has nothing to read and says nothing about the row.
    let source: string | undefined = unique[0];
    if (unique.length > 1) { // source: #54762
      try { source = mainHead ? read(mainHead, module, 0) ?? undefined : undefined; } catch { lost('heads hold different texts and none is the text of main'); continue; }
      if (!source || !unique.includes(source)) { lost('heads hold different texts and none is the text of main'); continue; }
    }
    if (!source) { lost('scene text not readable at the landed heads'); continue; }
    const rawUndo = undoEvidence?.(row.id, row.text, ref);
    const undo = typeof rawUndo === 'string' ? rawUndo : rawUndo?.text;
    const undoSeal = typeof rawUndo === 'string' ? undefined : rawUndo?.seal;
    const identity = undo ? (undoSeal ? [cellId, row, ref, source, undo, undoSeal] : [cellId, row, ref, source, undo]) : [cellId, row, ref, source];
    const key = 'scene-row:' + createHash('sha256').update(JSON.stringify(identity)).digest('hex');
    const retryKey = key + ':breaks';
    const retry = (reason: string) => { const count = Math.min(3, Number(cache[retryKey] ?? 0) + 1); cache[retryKey] = String(count); checkpoint?.(); lost(reason + ' (' + count + '/3)'); };
    const broken = () => retry('reader broke off');
    let lock: Awaited<ReturnType<typeof acquireLockAsync>> | undefined;
    let file: string | undefined;
    try {
      if (cacheRoot) {
        mkdirSync(cacheRoot, { recursive: true });
        file = join(cacheRoot, key.slice('scene-row:'.length) + '.json');
        // An answer is written in one move, so looking at the kept ones needs no lock and never waits for a reader.
        if (!options.keptOnly) lock = await acquireLockAsync(file + '.lock', { breakDeadHolder: true, maxTries: 5000 });
        try { const saved: unknown = JSON.parse(readFileSync(file, 'utf8')); if (typeof saved === 'string') cache[key] = saved; } catch { /* no complete saved answer */ }
      }
      let quote = cache[key];
      if (!quote && options.keptOnly) {
        lost('not read yet');
        options.onMissing?.(row.id, row.text, ref);
        continue;
      }
      if (!quote) {
        try {
          const result = await judge({ cellId, sceneReview: true, requirements: [{ id: row.id, text: row.text, classification: 'must' }], evidence: [{ id: 'SCENE', text: source }, ...(undo ? [{ id: 'UNDO', text: undo }] : [])] });
          if (!result.trusted) { retry('reader not trusted'); continue; }
          if (result.requirements.length !== 1) { broken(); continue; }
          const answer = result.requirements[0]!;
          if (answer.id !== row.id) { broken(); continue; }
          if (!answer.fulfilled) quote = 'not-measured';
          else {
            if (!answer.evidenceIds.includes('SCENE')) { retry('no quoted check line'); continue; }
            // A bare scene name, comment or paraphrase is not a measurement.
            const at = heads[sources.indexOf(source)]!;
            quote = [...sceneCheckLines(source, module, at.head!, at.pr, read)].filter(line => answer.reason.includes(line)).sort((a, b) => b.length - a.length)[0];
            if (!quote) { retry('no quoted check line'); continue; }
          }
          if (lock && !lock.stillHeld()) { broken(); continue; }
          if (file) {
            const tmp = file + '.' + process.pid + '.tmp';
            writeFileSync(tmp, JSON.stringify(quote));
            renameSync(tmp, file);
          }
          cache[key] = quote;
          checkpoint?.();
        } catch (error) {
          if (error instanceof TickBudgetExpired) throw error; // the round ended, the reader did not fail
          broken(); continue;
        }
      }
      if (answers && quote) answers[row.id] = quote === 'not-measured' ? 'the reader does not see it measured' : 'by reader';
      if (quote !== 'not-measured' && source.includes(quote)) passed.add(row.id);
    } finally { lock?.release(); }
  }
  return passed;
}
