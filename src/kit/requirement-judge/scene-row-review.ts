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
import { sceneFilesCalled } from './scene-reading.js';

export interface SceneRowReviewOptions {
  /** The signing pass may inspect durable answers, but must not ask the reader. */
  readonly keptOnly?: boolean;
  /** VERDICT-LINES: the comparisons a scene's answer hangs on count as well. Not asked for cells about money, secrets, permissions, deletion or customers. */
  readonly verdictLines?: boolean;
  /** Called for each row without a kept answer. */
  readonly onMissing?: (id: string, text: string, scene: string) => void;
  /** What the cell is about and what a review it names reported: words for the reader, never evidence. */
  readonly words?: (id: string, text: string) => string;
  /** SCENE-MEASURED-ON-MAIN: the main commit whose run of this scene (`world/scene`) counted. The reader gets the text that ran there. */
  readonly ranOnMain?: (scene: string) => string | undefined;
  /** A row about recorded type errors: the finished checks of main and the landed change. `same` names the question, so a later check of main does not ask it again. */
  readonly types?: (id: string, text: string) => { readonly check: string; readonly change: string; readonly same: string } | undefined;
}

/** What a row says when the reader read its scene and found no line that measures it. */
export const ROW_NOT_SEEN = 'the reader does not see it measured';
/** NO-MISSING-CHECK-WHILE-A-PROOF-WAITS: a scene proof that waits for its reading or a new run says nothing yet about a missing check in the scene. */
export const missingCheck = (rows: readonly string[], proof: { readonly state: string; readonly next?: string }): string =>
  !rows.length || proof.state === 'waits' && proof.next !== 'repair' ? '' : ` — the scene needs a check that measures ${rows.join(', ')}`;

const changedLines = (change: string): string[] => change.split('\n').filter(line => /^[+-](?![+-]{2} )/u.test(line) && line.slice(1).trim().length >= 8); // not-policy: a bracket alone names no repair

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
    if (!ref) continue;
    if (!evidence.passedProofs.has(proofKey(row.proof))) {
      if (answers) answers[row.id] ??= 'not measured: scene proof has not passed';
      continue;
    }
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
    const ranAt = options.ranOnMain?.(ref);
    if (ranAt) {
      try { source = read(ranAt, module, 0) ?? undefined; } catch { source = undefined; }
      if (!source) { lost('scene text not readable at the main commit it ran on'); continue; }
    } else if (unique.length > 1) { // source: #54762
      try { source = mainHead ? read(mainHead, module, 0) ?? undefined : undefined; } catch { lost('heads hold different texts and none is the text of main'); continue; }
      if (!source || !unique.includes(source)) { lost('heads hold different texts and none is the text of main'); continue; }
    }
    if (!source) { lost('scene text not readable at the landed heads'); continue; }
    const rawUndo = undoEvidence?.(row.id, row.text, ref);
    const undo = typeof rawUndo === 'string' ? rawUndo : rawUndo?.text;
    const undoSeal = typeof rawUndo === 'string' ? undefined : rawUndo?.seal;
    const types = options.types?.(row.id, row.text);
    const identity = types ? [cellId, row, ref, source, types.same, types.change] : undo ? (undoSeal ? [cellId, row, ref, source, undo, undoSeal] : [cellId, row, ref, source, undo]) : [cellId, row, ref, source];
    const keyOf = (parts: readonly unknown[]) => 'scene-row:' + createHash('sha256').update(JSON.stringify(parts)).digest('hex');
    const place = ranAt ? { pr: 0, head: ranAt } : heads[sources.indexOf(source)] ?? { pr: 0, head: mainHead ?? null };
    const files = place.head ? sceneFilesCalled(source, module, place.head, place.pr, read) : [];
    const words = options.words?.(row.id, row.text) ?? '';
    const key = keyOf([...identity, 'whole-scene', files, words]);
    // An answer of the narrower question that saw the measurement stands. «Not measured» of that question is asked again, once.
    const before = keyOf(identity);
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
      if (!quote) {
        let kept: unknown = cache[before];
        if (!kept && cacheRoot) try { kept = JSON.parse(readFileSync(join(cacheRoot, before.slice('scene-row:'.length) + '.json'), 'utf8')); } catch { /* never asked before */ }
        if (typeof kept === 'string' && kept !== 'not-measured') quote = cache[key] = kept;
      }
      if (!quote && options.keptOnly) {
        lost('not read yet');
        options.onMissing?.(row.id, row.text, ref);
        continue;
      }
      if (!quote) {
        try {
          const result = await judge({ cellId, sceneReview: true, requirements: [{ id: row.id, text: row.text, classification: 'must' }], evidence: [{ id: 'SCENE', text: source }, ...files.map((file, i) => ({ id: `SCENE-FILE-${i + 1}`, text: `// ${file.path}\n${file.text}` })),
            ...(words ? [{ id: 'CELL', text: words }] : []), ...(undo ? [{ id: 'UNDO', text: undo }] : []), ...(types ? [{ id: 'TYPES', text: types.check }, { id: 'CHANGE', text: types.change }] : [])] });
          if (!result.trusted) { retry('reader not trusted'); continue; }
          if (result.requirements.length !== 1) { broken(); continue; }
          const answer = result.requirements[0]!;
          const keepWhy = (reason: string) => { if (file) try { writeFileSync(file.replace(/\.json$/u, '.why.txt'), `${cellId} ${row.id} ${ref}\n${reason}\n`); } catch { /* the answer stands without its reason */ } };
          if (answer.id !== row.id) { broken(); continue; }
          if (!answer.fulfilled) {
            quote = 'not-measured';
            keepWhy(answer.reason);
          } else if (types && answer.evidenceIds.includes('TYPES') && answer.evidenceIds.includes('CHANGE')) {
            // The check says «absent»; how they went is read in the change, so one changed line stands in the answer.
            quote = changedLines(types.change).filter(line => answer.reason.includes(line)).sort((a, b) => b.length - a.length)[0];
            if (!quote) { retry('no quoted changed line'); continue; }
          } else {
            if (!answer.evidenceIds.some(id => id === 'SCENE' || id.startsWith('SCENE-FILE-'))) { retry('no quoted check line'); continue; }
            // A bare scene name, comment or paraphrase is not a measurement.
            const lines = [{ path: module, text: source }, ...files].flatMap(one => [...sceneCheckLines(one.text, one.path, place.head!, place.pr, read, { verdicts: options.verdictLines === true })]);
            // A reader that answers in JSON sometimes writes the quotes and line ends of the source a second time with a backslash.
            const said = options.verdictLines ? answer.reason + '\n' + answer.reason.replace(/\\n/gu, '\n').replace(/\\(["'`\\])/gu, '$1') : answer.reason;
            quote = lines.filter(line => said.includes(line)).sort((a, b) => b.length - a.length)[0];
            if (!quote) { keepWhy(`quoted no line that measures: ${answer.reason}`); retry('no quoted check line'); continue; }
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
      if (answers && quote) answers[row.id] = quote === 'not-measured' ? ROW_NOT_SEEN : 'by reader';
      if (quote !== 'not-measured' && [source, ...files.map(one => one.text), ...(types ? [types.change] : [])].some(text => text.includes(quote!))) passed.add(row.id);
    } finally { lock?.release(); }
  }
  return passed;
}
