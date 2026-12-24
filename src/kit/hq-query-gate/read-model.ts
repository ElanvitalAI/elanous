// kit/hq-query-gate/read-model — the gate's read model (runs inside the nexus worker thread · kit/hq-query-gate/worker.ts).
// One `work next` context is shared by every seat that asks: its git/gh/pane part for slowTtlMs, its ledger part until a
// ledger file's stamp moves (or ledgerMaxAgeMs). A `work next` is walked with every write held back: a walk that would claim
// answers needs-cli (the wrapper runs the real CLI); a walk that answers «일감 0» or «continue» writes the very rows the CLI
// writes (pull rows · the work fact) and prints the CLI's lines. `msg list` runs the CLI's own command in-process.
import { statSync } from 'node:fs';
import { join } from 'node:path';
import type { WorkNextContext } from '../work-pull/board-walk-live.js';
import { lookOnlyDeps, type BoardWorkNextResult, type WorkNextBoards } from '../work-pull/board-walk.js';
import type { WorkNextDeps } from '../../steward/space/work-next.js';
import type { HqAnswer, HqGatePolicy, HqQuery, MsgListQuery, WorkNextQuery } from './index.js';

export interface ReadModelStats { slowBuilds: number; ledgerBuilds: number; workNext: number; msgList: number; needsCli: number }

export interface ReadModelDeps {
  readonly now: () => number;
  readonly policy: () => HqGatePolicy;
  /** A fresh live context (lazy parts — nothing is read until asked). */
  readonly makeCtx: (now: number) => WorkNextContext;
  /** The ledger stamp: changes whenever a board · block · roster · priority file changes. */
  readonly stamp: () => string;
  /** The live boards one pull walks for a seat (kit/work-pull liveWorkNextBoards). */
  readonly boards: (q: WorkNextQuery, ctx: WorkNextContext) => WorkNextBoards;
  /** The walk (kit/work-pull workNextAcrossBoards). */
  readonly walk: (seat: string, boards: WorkNextBoards, opts: { scope?: string }) => BoardWorkNextResult;
  /** After a non-claim walk: the CLI's work fact (fed-state recordFact). */
  readonly fact: (seat: string, result: BoardWorkNextResult) => void;
  /** The «막히면 eln recipe find» line the CLI prints last (kit/recipe-book). Throws/'' = none. */
  readonly recipeLine: (text: string) => string;
  /** Run `msg list <argv>` in-process → the CLI's stdout · stderr · exit code. */
  readonly msgList: (argv: readonly string[]) => { code: number; stdout: string; stderr: string };
}

/** The CLI's text for a non-claim `work next` result (steward/space/work-next-cli runWorkNextCli · code 3/4). Pure. */
export function formatWorkNextAnswer(result: BoardWorkNextResult, json: boolean, recipeLine: string): string {
  if (json) return `${JSON.stringify(result)}\n`;
  const lines = [result.line];
  if (result.versionLine) lines.push(`(${result.versionLine})`);
  if (result.tried.length > 1 && result.code !== 3) lines.push(`(board ${result.version} — ${result.versionReason ?? 'fallthrough'})`);
  if (result.code === 3 && result.breakdown) lines.push(`(${result.breakdown})`);
  if (recipeLine) lines.push(recipeLine);
  return `${lines.join('\n')}\n`;
}

/** Hold every write of a walk: a look (no write, no network read) whose rows wait in `held` (flushed only for an answer the gate
 *  gives itself). `needsPull` hears what only the hand's own pull can do: close an obsolete repair cell, ask GitHub about a PR. */
export function heldBoards(boards: WorkNextBoards, held: Array<() => void>, needsPull: (why: string) => void = () => {}): WorkNextBoards {
  return {
    versions: boards.versions,
    depsFor: (v) => {
      const real = boards.depsFor(v);
      const look = lookOnlyDeps(real, {
        obsolete: (cell) => needsPull(`obsolete ${cell.id} waits to be closed`),
        unknown: (pr) => needsPull(`the state of PR #${pr} is not known here`),
      });
      return { ...look, record: (row) => { held.push(() => real.record?.(row)); } };
    },
  };
}

export function createReadModel(deps: ReadModelDeps): { run(q: HqQuery): HqAnswer; stats(): ReadModelStats } {
  const stats: ReadModelStats = { slowBuilds: 0, ledgerBuilds: 0, workNext: 0, msgList: 0, needsCli: 0 };
  let slow: { at: number; ctx: WorkNextContext } | undefined;
  let ledger: { at: number; stamp: string; slowAt: number; ctx: WorkNextContext } | undefined;

  const ctxNow = (): { ctx: WorkNextContext; ageMs: number; source: 'computed' | 'cache' } => {
    const now = deps.now();
    const policy = deps.policy();
    let source: 'computed' | 'cache' = 'cache';
    if (!slow || now - slow.at >= policy.slowTtlMs) { slow = { at: now, ctx: deps.makeCtx(now) }; stats.slowBuilds++; source = 'computed'; }
    const stamp = deps.stamp();
    if (!ledger || ledger.stamp !== stamp || ledger.slowAt !== slow.at || now - ledger.at >= policy.ledgerMaxAgeMs) {
      const fresh = deps.makeCtx(now);
      const s = slow.ctx;
      ledger = { at: now, stamp, slowAt: slow.at, ctx: { ...fresh, active: s.active, openPrs: s.openPrs, waitFacts: s.waitFacts, parkFacts: s.parkFacts, lanes: s.lanes, ...(s.prFacts ? { prFacts: s.prFacts } : {}), ...(s.prFactsError ? { prFactsError: s.prFactsError } : {}), ...(s.mergedPrs ? { mergedPrs: s.mergedPrs } : {}) } };
      stats.ledgerBuilds++;
    }
    return { ctx: ledger.ctx, ageMs: now - slow.at, source };
  };

  const workNext = (q: WorkNextQuery): HqAnswer => {
    stats.workNext++;
    const { ctx, ageMs, source } = ctxNow();
    const held: Array<() => void> = [];
    let pullOnly: string | undefined;
    const pullCtx = { ...ctx, handPool: { model: !q.handModel || q.handModel === '-' ? null : q.handModel, unknownRecorded: false } };
    const result = deps.walk(q.seat, heldBoards(deps.boards(q, pullCtx), held, (why) => { pullOnly ??= why; }), { ...(q.scope ? { scope: q.scope } : {}) });
    if (result.code === 0) { stats.needsCli++; return { kind: 'needs-cli', why: `work next: claimable ${result.cell.id} — the claim runs in the CLI`, ageMs }; }
    if (ctx.prFactsError?.()) pullOnly ??= 'the open PRs are not known here';
    if (pullOnly) { stats.needsCli++; return { kind: 'needs-cli', why: `work next: ${pullOnly} — the pull runs in the CLI`, ageMs }; }
    for (const write of held) { try { write(); } catch { /* a ledger row never blocks the answer (the CLI's rule) */ } }
    try { deps.fact(q.seat, result); } catch { /* fail-soft as in the CLI */ }
    let recipe = '';
    if (!q.json) { try { recipe = deps.recipeLine(result.line); } catch { recipe = ''; } }
    return { kind: 'answered', code: result.code, stdout: formatWorkNextAnswer(result, q.json, recipe), stderr: '', ageMs, source };
  };

  const msgList = (q: MsgListQuery): HqAnswer => {
    stats.msgList++;
    const r = deps.msgList(q.argv);
    return { kind: 'answered', code: r.code, stdout: r.stdout, stderr: r.stderr, ageMs: 0, source: 'ledger' };
  };

  return {
    run: (q) => {
      if (q.query === 'work-next') return workNext(q);
      if (q.query === 'msg-list') return msgList(q);
      throw new Error(`read model: ${q.query} is the door thread's (worker runDoorQuery)`);
    },
    stats: () => ({ ...stats }),
  };
}

// ── live wiring ───────────────────────────────────────────────────────────────────────────────────────────────────────────

function mtime(path: string): string {
  try { const s = statSync(path); return `${s.mtimeMs}:${s.size}`; } catch { return '-'; }
}

/** The ledger files a `work next` reads (board store ⊕ its WAL · blocks · block answers · roster · priority · pull policy). */
export function liveLedgerStamp(): string {
  const { effectiveInstanceRoot, releaseLedgerRoot } = require('../../instance/resolve.js') as typeof import('../../instance/resolve.js');
  const root = effectiveInstanceRoot();
  const rel = join(releaseLedgerRoot(), 'release');
  return [
    join(rel, 'features.sqlite'), join(rel, 'features.sqlite-wal'),
    join(root, 'steward', 'cell-blocks.jsonl'), join(root, 'steward', 'block-answers.jsonl'),
    join(root, 'steward', 'roster.json'), join(root, 'steward', 'priority-order.json'),
  ].map(mtime).join('|');
}

/** Run `eln msg list <argv>` in this process through the CLI's own command (kit: cli/msg-list-cli registerMsgListCommand). */
export function liveMsgList(argv: readonly string[]): { code: number; stdout: string; stderr: string } {
  const { Command } = require('commander') as typeof import('commander');
  const { registerMsgListCommand } = require('../../cli/msg-list-cli.js') as typeof import('../../cli/msg-list-cli.js');
  const out: string[] = [];
  const err: string[] = [];
  let code = 0;
  const program = new Command();
  program.exitOverride().configureOutput({ writeOut: (s) => { out.push(s.replace(/\n$/, '')); }, writeErr: (s) => { err.push(s.replace(/\n$/, '')); } });
  const msg = program.command('msg').exitOverride();
  registerMsgListCommand(msg, {
    out: { log: (...a: unknown[]) => { out.push(a.map(String).join(' ')); }, error: (...a: unknown[]) => { err.push(a.map(String).join(' ')); } },
    setExitCode: (c) => { code = c; },
  });
  try { program.parse(['msg', 'list', ...argv], { from: 'user' }); } catch (e) {
    if (!err.length) err.push(e instanceof Error ? e.message : String(e));
    code = code || 2;
  }
  const join2 = (xs: string[]): string => (xs.length ? `${xs.join('\n')}\n` : '');
  return { code, stdout: join2(out), stderr: join2(err) };
}

export function liveReadModel(policy: () => HqGatePolicy): ReturnType<typeof createReadModel> {
  const bw = require('../work-pull/board-walk-live.js') as typeof import('../work-pull/board-walk-live.js');
  const walkMod = require('../work-pull/board-walk.js') as typeof import('../work-pull/board-walk.js');
  return createReadModel({
    now: () => Date.now(),
    policy,
    makeCtx: (now) => bw.liveWorkNextContext(now, { localPrsOnly: true }),
    stamp: liveLedgerStamp,
    boards: (q, ctx) => bw.liveWorkNextBoards(q.seat, { ctx, ...(q.version ? { version: q.version } : {}) }),
    walk: (seat, boards, opts) => walkMod.workNextAcrossBoards(seat, boards, opts),
    fact: (seat, result) => {
      const { recordFact } = require('../../fed-state/ledger.js') as typeof import('../../fed-state/ledger.js');
      recordFact({ type: 'work', seat, state: result.code === 3 ? 'empty' : 'continue', ...('cell' in result ? { cell: result.cell.id } : {}), source: 'work-next' });
    },
    recipeLine: (text) => (require('../recipe-book/live.js') as typeof import('../recipe-book/live.js')).liveRecipeReachLine({ text, door: true }),
    msgList: liveMsgList,
  });
}
