// What each yellow cell needs next, from facts only: the board, main and the sealed store. green-prepare@1 sends the cell there, and green-verify@1 measures
// the cells of which this says «measure». One rule for both, so a cell never stands between them.
import { createHash } from 'node:crypto';
import { gitAt } from '../../git-fs/smart-run.js';
import { cellProofRound, contractHash, promiseRows, promiseScenes, proofHashes, type ProofRound, type ProofState } from '../cell-proof/index.js';
import { sensitiveContract } from '../cell-proof/prove.js';
import { contractRowsState, copiedRows } from '../goal-contract/copied-rows.js';
import type { GoalContract } from '../goal-contract/index.js';
import { bindPlannedScenes } from '../requirement-judge/contract-evidence.js';
import type { Need, PrepareCell } from './green-prepare.js';
import { scenesAt, type BoardCell } from './green-state-live.js';

export interface ProofView { readonly scenes: ReadonlySet<string>; readonly round: ProofRound; readonly ids: ReadonlySet<string>; /** cell → landings whose title on main names it */ readonly named: ReadonlyMap<string, readonly number[]>; readonly of: (c: BoardCell) => { readonly contract: GoalContract; readonly prs: readonly number[]; readonly state: ProofState } }
/** One look at main and the store, for all who ask in one round. */
export function proofView(o: { readonly board: readonly BoardCell[]; readonly repo: string; readonly main: string; readonly stampRoot: string }): ProofView {
  const round = cellProofRound(o.repo, o.main, () => o.stampRoot), ids = new Set(o.board.map(c => c.id)), seen = new Map<string, ReturnType<ProofView['of']>>();
  const named = new Map<string, number[]>(), log = gitAt(o.repo)(['log', '--first-parent', '--format=%s', o.main]);
  for (const line of log.status === 0 ? log.stdout.split('\n') : []) { const pr = Number(/\(#(\d+)\)$/u.exec(line)?.[1]); if (pr && !/\brevert\b/iu.test(line)) for (const word of new Set(line.match(/[A-Z0-9][A-Z0-9.-]+[A-Z0-9]/gu) ?? [])) if (ids.has(word)) named.set(word, [...named.get(word) ?? [], pr]); }
  return { scenes: scenesAt(o.repo, o.main), round, ids, named, of: c => {
    let got = seen.get(c.id); if (!got) { const contract = bindPlannedScenes(c.contract as GoalContract, c.id), prs = [...new Set([...(c.evidence ?? '').matchAll(/#(\d{3,6})\b/gu)].map(m => Number(m[1])))]; seen.set(c.id, got = { contract, prs, state: round(c.id, contract, prs, id => ids.has(id)) }); }
    return got;
  } };
}

/** Another mark = the store or the landings say something else about the cell. */
export const stateMark = (prs: readonly number[], s: ProofState): string => JSON.stringify([prs, s.state === 'waits' || s.state === 'refused' ? s.why : s.state]);

const DAY = 24 * 3_600_000;   // not-policy: an older look at main says nothing about main today
const FU_MAIN = /^FU-MAIN-[0-9A-F]{8,}$/u;
export interface MainTests { readonly at: number; readonly cells: Readonly<Record<string, { readonly now: string; readonly hosts?: readonly string[]; readonly why?: string }>> }
export interface NeedFacts {
  readonly id: string; readonly prs: readonly number[]; /** those that are on main */ readonly landed: readonly number[]; /** landings that name it and stand nowhere in its evidence */ readonly unbound: readonly number[]; /** its rows are its own words */ readonly own: boolean;
  /** scenes it names · those that are not on main */ readonly scenes: readonly string[]; readonly missing: readonly string[]; readonly state: ProofState;
  /** a landing changed the product */ readonly product: boolean; /** a row asks for a real device or a figure after an install */ readonly live: boolean; /** the measuring gave it up, with this cause */ readonly aside?: string;
  /** a repair cell of main: what its named test says now on two servers · `none` = nobody looked in the last day */ readonly test?: 'green' | 'red' | 'unknown' | 'none'; /** why nobody can tell */ readonly testWhy?: string;
  /** sensitive promises stay on the trace or person road */ readonly sensitive?: boolean; readonly contract?: GoalContract;
}
export function needOf(f: NeedFacts): readonly [Need, string] {
  const s = f.state, why = s.state === 'refused' || s.state === 'waits' ? s.why : '';
  const sensitive = f.sensitive || !!f.contract && sensitiveContract(f.contract);
  // A cell that only asks for a scene ends with what it asks for, never by a proof of its own.
  if (f.id.startsWith('SCENE-AUTHOR-')) return ['close', 'it ends when its target is well on main'];
  // A repair cell of main ends when its test is green on two servers and nobody repaired it. With a repair of its own it is measured by that one, as any other cell.
  if (FU_MAIN.test(f.id)) {
    if (f.test === 'red') return ['implement', 'its test is red on main']; if (f.test === 'unknown') return ['trace', f.testWhy || 'two servers do not agree on its test'];
    if (f.test !== 'green') return ['close', 'it waits for a new look at its test on main']; if (!f.landed.length) return ['close', 'its test is green on two servers and no repair of it landed'];
  }
  if (!f.landed.length && f.unbound.length) return ['trace', `#${f.unbound.slice(0, 3).join(', #')} on main names it and is not bound to it`];
  if (!f.landed.length) return ['implement', f.prs.length ? `#${f.prs.join(', #')} is not on main` : 'no pull request'];
  if (s.state === 'accepted') return ['sign-wait', 'measured and read: the judge signs it'];
  if (s.state === 'refused') return why.startsWith('its scene is red on main') ? ['repair', why] : ['rescene', why];
  if (s.state === 'waits' && s.next === 'repair') return ['fix-scene', why];
  if (!f.own) return ['rewrite', 'its rows are empty, copied or drafted by a program'];
  if (!f.scenes.length || f.missing.length) return [f.live ? 'live-rows' : 'write-scene', f.missing.length ? `not on main: ${f.missing.join(', ')}` : 'no row names a scene'];
  if (s.state === 'waits' && !s.next) return ['trace', why];
  // What was proven and only moved is measured again before anything is asked about its landing.
  if (s.state === 'waits' && s.next === 'read' || s.state === 'waits' && !why.startsWith('the scene proof could not be measured') && !f.aside) return ['measure', why];
  if (f.aside) return ['trace', f.aside];
  if (!f.product) return sensitive ? ['trace', 'its promise is sensitive and stays on the trace or person road'] : ['measure', 'its landing changed only scenes or tests; propose a product break'];
  return ['measure', why || 'never measured'];
}

/** Every yellow cell with its one next step. */
export function readNeeds(o: { readonly board: readonly BoardCell[]; readonly view: ProofView; readonly organ: (cell: string) => string; readonly aside: Readonly<Record<string, { readonly why: string; readonly mark?: string }>>; readonly repo?: string; readonly main?: string; /** words of a row that only a real device or an install can show */ readonly live: readonly string[]; /** what the named tests of main's repair cells say now */ readonly tests?: MainTests | null; readonly now?: number }): PrepareCell[] {
  const copied = new Set(copiedRows(o.board).flatMap(r => r.field === 'claim' ? [] : r.cells)), live = o.live.length ? new RegExp(o.live.join('|'), 'iu') : null, onMain = new Map<number, boolean>(), tests = o.tests && (o.now ?? 0) - o.tests.at < DAY ? o.tests.cells : {};
  return o.board.filter(c => c.status === 'yellow').map((c): PrepareCell => {
    if (!c.contract) return { cell: c.id, promise: '', organ: '', need: 'rewrite', why: 'no contract', mark: 'none' };
    const { contract, prs, state } = o.view.of(c), scenes = promiseScenes(contract), missing = scenes.filter(s => !o.view.scenes.has(s)), organ = o.organ(c.id), kept = o.aside[c.id], aside = kept && (kept.mark ?? stateMark(prs, state)) === stateMark(prs, state) ? kept.why : undefined;
    const landed = prs.filter(pr => { if (!onMain.has(pr)) onMain.set(pr, o.view.round.lastLanded([pr]) !== undefined); return onMain.get(pr)!; });
    const seen = tests[c.id], test = !seen ? 'none' as const : seen.now === 'red' ? 'red' as const : seen.now === 'green' && new Set(seen.hosts).size >= 2 ? 'green' as const : 'unknown' as const;
    // Product landings keep their established marks byte-for-byte. Only a landing with no
    // product file needs scene hashes in its mark, so a new main does not re-ask every cell.
    const sensitive = sensitiveContract(contract);
    const [need, why] = needOf({ id: c.id, test, ...(seen?.why ? { testWhy: seen.why } : {}), prs, landed, own: !copied.has(c.id) && contractRowsState(c, [], []).state === 'own', unbound: (o.view.named.get(c.id) ?? []).filter(pr => !prs.includes(pr)), scenes, missing, state, product: !!organ, sensitive, contract, live: !!live && promiseRows(contract).some(r => live.test(r.text)), ...(aside ? { aside } : {}) });
    const sceneOnly = need === 'measure' && !organ, sceneFiles = sceneOnly && o.repo && o.main ? proofHashes(o.repo, o.main, scenes, []).sceneFiles : {};
    const promise = contractHash(contract), markData = sceneOnly ? [promise, prs, need, why, sceneFiles] : [promise, prs, need, why]; return { cell: c.id, promise, organ, need, why: why.slice(0, 200), product: !!organ, mark: createHash('sha256').update(JSON.stringify(markData)).digest('hex').slice(0, 16) };
  });
}
