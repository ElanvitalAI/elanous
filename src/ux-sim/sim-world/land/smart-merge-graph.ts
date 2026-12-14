// SMART-MERGE-GRAPH (0.4.5 · 대표 12-04 06:50) — the real graphs/land/smart-merge.yaml run by the graph runner over REAL git repos
// (a bare origin ⊕ a land clone in the scene's universe). Fakes only at the boundaries: the PR cache, the LLM brains, the
// typecheck ⊕ focused tests, generator processes, the decision card and the knowhow ledger.
// Done when: a clean merge is pushed (plain push) with a receipt the train reads.
// Done when: a textual conflict is resolved hunk by hunk by the LLM (both sides kept) and verified.
// Done when: a conflict no brain can resolve (one side only) → autopsy@1 → lesson → the author's card · the branch is untouched.
// Done when: a stale-base revert (the author's main merge dropped main's lines) is detected and the lines are restored.
// Done when: lines the PR MOVED to another file are not a revert (the #42412 false refusal).
// Done when: a lockfile conflict is resolved by code (main's copy ⊕ generator) — no LLM call.
// Done when: two PRs adding sim entries at the same spot of a scenario registry (YAML ⊕ expect JSON) merge as a union by code (#42529).
// Edge: conflict markers committed in the head are found and resolved before the push (#42378).
// Edge: main moves between the merge and the push → the graph merges the new main again.
// Edge: the first brains are unavailable / fail → the next brain resolves.
// Edge: verify RED after the LLM → one retry that merges again WITHOUT rerere (never replays the refused resolution · live #42378).
// Edge: a hot file (≥ 3 conflicts in the window) with 3 PRs → one merges at a time (the others queue, then merge).
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runSmartMergeGraph, readSmartMergeReceipt, type SmartMergeBoundaries, type SmartMergeEnv, type SmartMergeRunResult } from '../../../land-graph/smart-merge/body.js';
import { kitKnownPatterns, loadSmartMergeGraphPolicy } from '../../../land-graph/smart-merge/live.js';
import type { LlmResolve } from '../../../kit/smart-merge/conflict-ladder.js';
import type { IntentAnswer } from '../../../land-graph/smart-merge/plan.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const GIT_ENV = { GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@localhost', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@localhost', GIT_CONFIG_NOSYSTEM: '1' };

interface World {
  root: string; origin: string; dev: string; land: string;
  git(args: string[], cwd?: string): string;
  write(path: string, text: string): void;
  commit(msg: string): string;
  branch(name: string, from: string): void;
  push(ref: string): void;
  remoteHead(ref: string): string;
}

function makeWorld(ctx: SimWorldScenarioContext, tag: string): World {
  const root = mkdtempSync(join(ctx.universeRoot, `sm-${tag}-`));
  const origin = join(root, 'origin.git'); const dev = join(root, 'dev'); const land = join(root, 'land');
  const git = (args: string[], cwd = dev) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV }, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(['init', '-q', '--bare', '-b', 'main', origin], root);
  git(['clone', '-q', origin, dev], root);
  git(['checkout', '-q', '-b', 'main']);
  const w: World = {
    root, origin, dev, land, git,
    write(path, text) { mkdirSync(dirname(join(dev, path)), { recursive: true }); writeFileSync(join(dev, path), text); },
    commit(msg) { git(['add', '-A']); git(['commit', '-q', '-m', msg]); return git(['rev-parse', 'HEAD']); },
    branch(name, from) { git(['checkout', '-q', '-B', name, from]); },
    push(ref) { git(['push', '-q', 'origin', `HEAD:refs/heads/${ref}`]); },
    remoteHead(ref) { return git(['ls-remote', origin, `refs/heads/${ref}`]).split('\t')[0] ?? ''; },
  };
  return w;
}

function cloneLand(w: World): void { w.git(['clone', '-q', w.origin, w.land], w.root); }

const lines = (prefix: string, n: number, from = 0) => Array.from({ length: n }, (_, i) => `export const ${prefix}${i + from} = ${i + from};`).join('\n');

/** The fake brain: keeps BOTH sides of every marker block (ours then theirs · base dropped). */
export function unionResolve(text: string): string {
  const out: string[] = []; let mode: 'out' | 'ours' | 'base' | 'theirs' = 'out';
  for (const l of text.split('\n')) {
    if (l.startsWith('<<<<<<<')) { mode = 'ours'; continue; }
    if (l.startsWith('|||||||')) { mode = 'base'; continue; }
    if (l === '=======' && mode !== 'out') { mode = 'theirs'; continue; }
    if (l.startsWith('>>>>>>>')) { mode = 'out'; continue; }
    if (mode !== 'base') out.push(l);
  }
  return out.join('\n');
}
/** main's side (theirs) of one marker block, markers dropped. */
function theirsOf(hunk: string): string {
  const out: string[] = []; let mode: 'skip' | 'theirs' = 'skip';
  for (const l of hunk.split('\n')) {
    if (l === '=======') { mode = 'theirs'; continue; }
    if (l.startsWith('>>>>>>>')) break;
    if (mode === 'theirs') out.push(l);
  }
  return out.join('\n');
}
/** A wrong brain: takes ours wholesale (drops main's change). */
function oursOnly(text: string): string {
  const out: string[] = []; let mode: 'out' | 'ours' | 'skip' = 'out';
  for (const l of text.split('\n')) {
    if (l.startsWith('<<<<<<<')) { mode = 'ours'; continue; }
    if (l.startsWith('|||||||') || (l === '=======' && mode !== 'out')) { mode = 'skip'; continue; }
    if (l.startsWith('>>>>>>>')) { mode = 'out'; continue; }
    if (mode !== 'skip') out.push(l);
  }
  return out.join('\n');
}

interface Fakes {
  brainCalls: string[]; cards: { cls: string; detail: string }[]; lessons: string[]; execs: string[]; checks: number;
  intentAsks: { files: readonly string[]; waitMs: number }[]; ownerAsks: number; fixups: number;
}

function boundaries(w: World, prs: Record<number, string>, opts: {
  brain?: (name: string) => LlmResolve | null;
  onCheck?: (n: number) => void;
  /** checks verdict per call (1-based) — default green */
  verdict?: (n: number) => 'green' | 'red';
  delayMs?: number;
  /** the supervisors' answers (intent context) · absent = no intent port */
  intent?: (files: readonly string[]) => IntentAnswer[];
  /** the owning supervisor's answer · absent = no owner port · null = silent */
  owner?: () => { from: string; text: string } | null;
  /** the follow-up edit · absent = no fixup port */
  fixup?: (files: Record<string, string>) => Record<string, string> | null;
} = {}): { b: SmartMergeBoundaries; f: Fakes } {
  const f: Fakes = { brainCalls: [], cards: [], lessons: [], execs: [], checks: 0, intentAsks: [], ownerAsks: 0, fixups: 0 };
  const sleep = () => new Promise((r) => setTimeout(r, opts.delayMs ?? 0));
  const b: SmartMergeBoundaries = {
    async resolvePr(pr) {
      await sleep();
      const branch = prs[pr];
      if (!branch) return { ok: false, pr, why: 'not open' };
      return { ok: true, pr, head: w.remoteHead(branch), branch, body: `PR #${pr} — sim change on ${branch}` };
    },
    brain(name) {
      const inner = opts.brain ? opts.brain(name) : (async (_p: string, text: string) => unionResolve(text));
      if (!inner) { f.brainCalls.push(`${name}:unavailable`); return null; }
      return async (p, text, wt, c) => { f.brainCalls.push(name); return inner(p, text, wt, c); };
    },
    async checks() {
      f.checks += 1; opts.onCheck?.(f.checks); await sleep();
      return (opts.verdict?.(f.checks) ?? 'green') === 'red' ? { verdict: 'red', detail: 'src/c.ts(4,1): error TS2345 (sim)' } : { verdict: 'green', detail: 'sim checks green' };
    },
    exec(argv, cwd) { f.execs.push(argv.join(' ')); writeFileSync(join(cwd, 'bun.lock'), '# regenerated from package.json (sim generator)\n'); return { ok: true, out: '' }; },
    card(c) { f.cards.push({ cls: c.cls, detail: c.detail }); },
    lesson(l) { if (!f.lessons.includes(l.title)) f.lessons.push(l.title); },
    ...(opts.intent ? { async intent(q: { files: readonly string[]; waitMs: number }) { f.intentAsks.push({ files: q.files, waitMs: q.waitMs }); return opts.intent!(q.files); } } : {}),
    ...(opts.owner ? { async askOwner() { f.ownerAsks += 1; return opts.owner!(); } } : {}),
    ...(opts.fixup ? { async fixup(q: { files: Record<string, string> }) { f.fixups += 1; return opts.fixup!(q.files); } } : {}),
    now: () => Date.now(),
  };
  return { b, f };
}

function envOf(w: World): SmartMergeEnv {
  const { known, generators } = kitKnownPatterns();
  return { repo: w.land, remote: 'origin', mainBranch: 'main', landDir: join(w.root, 'land-graph'), known, generators, pushToPr: true };
}

async function run(ctx: SimWorldScenarioContext, w: World, pr: number, b: SmartMergeBoundaries): Promise<SmartMergeRunResult> {
  return runSmartMergeGraph(pr, envOf(w), b, loadSmartMergeGraphPolicy(), { root: join(w.root, 'graph-state') });
}

// the graph pushed from the land clone: fetch into the dev clone before reading the pushed head
const fileAt = (w: World, ref: string, path: string) => { try { w.git(['fetch', '-q', 'origin']); return w.git(['show', `${ref}:${path}`]); } catch { return ''; } };
const fail = (reason: string, observed: unknown) => ({ ok: false as const, reason, diff: JSON.stringify(observed).slice(0, 1500) });

/** base main with one file, pushed. */
function base(w: World, seed: number): void {
  w.write('src/base.ts', `${lines('b', 3 + seed)}\n`);
  w.commit('base'); w.push('main');
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SMART-MERGE-CLEAN',
    title: 'a clean merge is pushed with a receipt the train reads',
    async run(ctx) {
      const w = makeWorld(ctx, 'clean'); base(w, ctx.seed);
      w.branch('pr/1', 'main'); w.write('src/a.ts', `${lines('a', ctx.seed + 2)}\n`); w.commit('feat: a'); w.push('pr/1');
      w.branch('main', 'main'); w.write('src/b.ts', `${lines('m', 2)}\n`); w.commit('main: b'); w.push('main');
      cloneLand(w);
      const before = w.remoteHead('pr/1');
      const { b, f } = boundaries(w, { 1: 'pr/1' });
      const r = await run(ctx, w, 1, b);
      const after = w.remoteHead('pr/1');
      const rc = readSmartMergeReceipt(envOf(w).landDir, 1, after);
      ctx.recorder.event('clean', { outcome: r.outcome, state: r.state, before, after, receipt: !!rc });
      if (r.outcome !== 'merged' || after === before || !rc || rc.headAfter !== after || !fileAt(w, after, 'src/b.ts') || f.brainCalls.length)
        return fail('clean merge not pushed with a receipt', { r, after, before, rc, brain: f.brainCalls });
      return { ok: true };
    },
  },
  {
    id: 'SMART-MERGE-TEXT-CONFLICT',
    title: 'a textual conflict is resolved hunk by hunk by the LLM — both sides kept — and verified',
    async run(ctx) {
      const w = makeWorld(ctx, 'text'); w.write('src/c.ts', `${lines('k', ctx.seed)}\nexport const slot = 0;\n`); w.commit('base'); w.push('main');
      w.branch('pr/2', 'main'); w.write('src/c.ts', `${lines('k', ctx.seed)}\nexport const prSide = 3;\n`); w.commit('feat: pr side'); w.push('pr/2');
      w.branch('main', 'main'); w.git(['reset', '-q', '--hard', 'origin/main']); w.write('src/c.ts', `${lines('k', ctx.seed)}\nexport const mainSide = 2;\n`); w.commit('main side'); w.push('main');
      cloneLand(w);
      const { b, f } = boundaries(w, { 2: 'pr/2' });
      const r = await run(ctx, w, 2, b);
      const after = w.remoteHead('pr/2'); const c = fileAt(w, after, 'src/c.ts');
      ctx.recorder.event('text-conflict', { outcome: r.outcome, resolutions: r.resolutions, brain: f.brainCalls });
      if (r.outcome !== 'merged' || !c.includes('prSide') || !c.includes('mainSide') || /<<<<<<<|>>>>>>>/.test(c) || !r.resolutions.some((x) => x.type === 'llm'))
        return fail('conflict not resolved with both sides', { r, c });
      return { ok: true };
    },
  },
  {
    id: 'SMART-MERGE-UNRESOLVABLE-CARD',
    title: 'a conflict no brain resolves (one side only) → autopsy@1 → lesson → the author\'s card · branch untouched',
    async run(ctx) {
      const w = makeWorld(ctx, 'card'); w.write('src/c.ts', `${lines('k', ctx.seed)}\nexport const slot = 0;\n`); w.commit('base'); w.push('main');
      w.branch('pr/3', 'main'); w.write('src/c.ts', `${lines('k', ctx.seed)}\nexport const prSide = 3;\n`); w.commit('feat: pr side'); w.push('pr/3');
      w.branch('main', 'main'); w.git(['reset', '-q', '--hard', 'origin/main']); w.write('src/c.ts', `${lines('k', ctx.seed)}\nexport const mainSide = 2;\n`); w.commit('main side'); w.push('main');
      cloneLand(w);
      const before = w.remoteHead('pr/3');
      const { b, f } = boundaries(w, { 3: 'pr/3' }, { brain: () => async (_p, text) => oursOnly(text) });
      const r = await run(ctx, w, 3, b);
      ctx.recorder.event('card', { outcome: r.outcome, cls: r.cls, autopsy: r.autopsy, cards: f.cards.length, lessons: f.lessons });
      if (r.outcome !== 'card' || r.cls !== 'merge-conflict' || f.cards.length !== 1 || f.lessons.length !== 1 || !r.autopsy || w.remoteHead('pr/3') !== before || !r.path.includes('autopsy'))
        return fail('unresolvable conflict did not end in autopsy → lesson → card', { r, cards: f.cards, lessons: f.lessons });
      return { ok: true };
    },
  },
  {
    id: 'SMART-MERGE-STALE-BASE-REVERT',
    title: 'the author\'s main merge dropped main\'s lines → detected and restored from main',
    async run(ctx) {
      const w = makeWorld(ctx, 'stale'); w.write('src/f.ts', `${lines('f', 3)}\n`); w.commit('base'); w.push('main');
      const baseSha = w.git(['rev-parse', 'HEAD']);
      w.write('src/f.ts', `${lines('f', 3)}\n${lines('x', 12 + ctx.seed)}\n`); w.commit('feat: X adds lines (#900)'); w.push('main');
      w.branch('pr/4', baseSha); w.write('src/g.ts', `${lines('g', 2)}\n`); w.commit('feat: g');
      // the author merges main, then commits a stale copy of f.ts inside the merge (the #40164 shape)
      w.git(['merge', '-q', '--no-edit', 'origin/main']); w.write('src/f.ts', `${lines('f', 3)}\n`); w.git(['add', '-A']); w.git(['commit', '-q', '--amend', '--no-edit']); w.push('pr/4');
      cloneLand(w);
      const { b } = boundaries(w, { 4: 'pr/4' });
      const r = await run(ctx, w, 4, b);
      const f = fileAt(w, w.remoteHead('pr/4'), 'src/f.ts');
      ctx.recorder.event('stale-base', { outcome: r.outcome, resolutions: r.resolutions });
      if (r.outcome !== 'merged' || !f.includes(`x${11 + ctx.seed}`) || !r.resolutions.some((x) => x.type === 'restore' && x.path === 'src/f.ts'))
        return fail('stale-base revert not restored', { r, f });
      return { ok: true };
    },
  },
  {
    id: 'SMART-MERGE-MOVED-LINES',
    title: 'lines the PR moved to another file are a move, not a revert (#42412)',
    async run(ctx) {
      const w = makeWorld(ctx, 'moved'); w.write('src/f.ts', `${lines('f', 3)}\n`); w.commit('base'); w.push('main');
      const block = lines('mv', 12 + ctx.seed);
      w.write('src/f.ts', `${lines('f', 3)}\n${block}\n`); w.commit('feat: block (#901)'); w.push('main');
      w.branch('pr/5', 'main'); w.write('src/f.ts', `${lines('f', 3)}\n`); w.write('src/h.ts', `${block}\n`); w.commit('refactor: move the block to h.ts'); w.push('pr/5');
      w.branch('main', 'main'); w.git(['reset', '-q', '--hard', 'origin/main']); w.write('src/other.ts', `${lines('o', 2)}\n`); w.commit('main: other'); w.push('main');
      cloneLand(w);
      const { b, f } = boundaries(w, { 5: 'pr/5' });
      const r = await run(ctx, w, 5, b);
      const rc = r.receiptPath ? JSON.parse(readFileSync(r.receiptPath, 'utf8')) as { verify: { moved: number } } : null;
      ctx.recorder.event('moved', { outcome: r.outcome, moved: rc?.verify.moved, cards: f.cards.length });
      if (r.outcome !== 'merged' || !rc || rc.verify.moved < 1 || f.cards.length) return fail('a move was refused as a revert', { r, rc, cards: f.cards });
      return { ok: true };
    },
  },
  {
    id: 'SMART-MERGE-LOCKFILE',
    title: 'a lockfile conflict is resolved by code (main\'s copy ⊕ generator) — no LLM call',
    async run(ctx) {
      const w = makeWorld(ctx, 'lock'); w.write('bun.lock', 'lock v0\n'); w.write('package.json', '{ "name": "sim", "version": "1.0.0" }\n'); w.commit('base'); w.push('main');
      w.branch('pr/6', 'main'); w.write('bun.lock', `lock pr ${ctx.seed}\n`); w.write('src/p.ts', `${lines('p', 2)}\n`); w.commit('feat: dep'); w.push('pr/6');
      w.branch('main', 'main'); w.git(['reset', '-q', '--hard', 'origin/main']); w.write('bun.lock', 'lock main\n'); w.commit('main: dep'); w.push('main');
      cloneLand(w);
      const { b, f } = boundaries(w, { 6: 'pr/6' });
      const r = await run(ctx, w, 6, b);
      ctx.recorder.event('lockfile', { outcome: r.outcome, resolutions: r.resolutions, brain: f.brainCalls, execs: f.execs });
      if (r.outcome !== 'merged' || f.brainCalls.length || !r.resolutions.some((x) => x.type === 'known:lockfile') || !f.execs.length)
        return fail('lockfile conflict not resolved by code', { r, brain: f.brainCalls, execs: f.execs });
      return { ok: true };
    },
  },
  {
    id: 'SMART-MERGE-REGISTRY-UNION',
    title: 'two PRs add sim entries at the same spot of a scenario registry (YAML ⊕ expect JSON) → union by code, no LLM (#42529)',
    async run(ctx) {
      const w = makeWorld(ctx, 'registry');
      const yaml = (ids: string[]) => ['# sim pack', 'schema: 1', 'world: worker', 'scenarios:', ...ids.map((id) => `  - { id: ${id}, module: src/ux-sim/sim-world/worker/scenarios.ts }`), ''].join('\n');
      const json = (ids: string[]) => `${JSON.stringify({ schema: 1, entries: Object.fromEntries(ids.map((id) => [`worker/${id}`, { expect: 'green', reason: `${id} sim` }])) }, null, 2)}\n`;
      const baseIds = Array.from({ length: 2 + ctx.seed }, (_, i) => `WORKER-BASE-${i}`);
      w.write('src/ux-sim/worlds/sim-world-worker.yaml', yaml(baseIds)); w.write('src/ux-sim/worlds/expect/worker.json', json(baseIds)); w.commit('base'); w.push('main');
      w.branch('pr/14', 'main'); w.write('src/ux-sim/worlds/sim-world-worker.yaml', yaml([...baseIds, 'WORKER-PR-SCENE'])); w.write('src/ux-sim/worlds/expect/worker.json', json([...baseIds, 'WORKER-PR-SCENE'])); w.commit('test(sim): pr scene'); w.push('pr/14');
      w.branch('main', 'origin/main'); w.write('src/ux-sim/worlds/sim-world-worker.yaml', yaml([...baseIds, 'WORKER-MAIN-SCENE'])); w.write('src/ux-sim/worlds/expect/worker.json', json([...baseIds, 'WORKER-MAIN-SCENE'])); w.commit('test(sim): main scene'); w.push('main');
      cloneLand(w);
      const { b, f } = boundaries(w, { 14: 'pr/14' });
      const r = await run(ctx, w, 14, b);
      const head = w.remoteHead('pr/14');
      const y = fileAt(w, head, 'src/ux-sim/worlds/sim-world-worker.yaml'); const j = fileAt(w, head, 'src/ux-sim/worlds/expect/worker.json');
      let parsed = false; try { const o = JSON.parse(j) as { entries: Record<string, unknown> }; parsed = !!o.entries['worker/WORKER-PR-SCENE'] && !!o.entries['worker/WORKER-MAIN-SCENE']; } catch { parsed = false; }
      ctx.recorder.event('registry-union', { outcome: r.outcome, resolutions: r.resolutions, brain: f.brainCalls });
      if (r.outcome !== 'merged' || f.brainCalls.length || !parsed || !y.includes('WORKER-PR-SCENE') || !y.includes('WORKER-MAIN-SCENE') || /<<<<<<<|>>>>>>>/.test(y + j))
        return fail('registry entries were not merged as a union by code', { r, brain: f.brainCalls, y, j });
      return { ok: true };
    },
  },
  {
    id: 'SMART-MERGE-MARKERS-IN-HEAD',
    title: 'conflict markers committed in the head are resolved before the push (#42378)',
    async run(ctx) {
      const w = makeWorld(ctx, 'markers'); base(w, ctx.seed);
      w.branch('pr/7', 'main');
      w.write('src/k.ts', ['export const k0 = 0;', '<<<<<<< HEAD', 'export const kOurs = 1;', '=======', 'export const kTheirs = 2;', '>>>>>>> origin/main', ''].join('\n'));
      w.commit('feat: k (bad merge left markers)'); w.push('pr/7');
      w.branch('main', 'main'); w.git(['reset', '-q', '--hard', 'origin/main']); w.write('src/other.ts', `${lines('o', 2)}\n`); w.commit('main: other'); w.push('main');
      cloneLand(w);
      const { b } = boundaries(w, { 7: 'pr/7' });
      const r = await run(ctx, w, 7, b);
      const k = fileAt(w, w.remoteHead('pr/7'), 'src/k.ts');
      ctx.recorder.event('markers', { outcome: r.outcome, state: r.state });
      if (r.outcome !== 'merged' || r.state !== 'markers' || /<<<<<<<|>>>>>>>/.test(k) || !k.includes('kOurs') || !k.includes('kTheirs'))
        return fail('markers in the head reached the push', { r, k });
      return { ok: true };
    },
  },
  {
    id: 'SMART-MERGE-MAIN-MOVES',
    title: 'main moves between the merge and the push on a file the PR changes → the graph merges the new main again',
    async run(ctx) {
      const w = makeWorld(ctx, 'moves'); base(w, ctx.seed);
      w.write('src/shared.ts', `${lines('s', 12)}\n`); w.commit('base: shared'); w.push('main');
      w.branch('pr/8', 'main'); w.write('src/a.ts', `${lines('a', 2)}\n`); w.write('src/shared.ts', `export const prTop = 1;\n${lines('s', 12)}\n`); w.commit('feat: a'); w.push('pr/8');
      w.branch('main', 'main'); w.write('src/b.ts', `${lines('m', 2)}\n`); w.commit('main: b'); w.push('main');
      cloneLand(w);
      let moved = '';
      const { b } = boundaries(w, { 8: 'pr/8' }, { onCheck: (n) => {
        if (n !== 1) return;
        w.branch('main', 'origin/main'); w.git(['pull', '-q', '--ff-only', 'origin', 'main']); w.write('src/late.ts', `${lines('late', 2)}\n`);
        w.write('src/shared.ts', `${lines('s', 12)}\nexport const mainBottom = 1;\n`); moved = w.commit('main: late'); w.push('main');
      } });
      const r = await run(ctx, w, 8, b);
      const after = w.remoteHead('pr/8');
      const rc = r.receiptPath ? JSON.parse(readFileSync(r.receiptPath, 'utf8')) as { main: string } : null;
      ctx.recorder.event('main-moves', { outcome: r.outcome, merges: r.path.filter((p) => p === 'merge').length });
      if (r.outcome !== 'merged' || r.path.filter((p) => p === 'merge').length !== 2 || rc?.main !== moved || !fileAt(w, after, 'src/late.ts'))
        return fail('a main move during the merge was not merged again', { r, rc, moved });
      return { ok: true };
    },
  },
  {
    id: 'SMART-MERGE-BRAIN-FALLBACK',
    title: 'brain unavailable → brain failing → the next brain resolves',
    async run(ctx) {
      const w = makeWorld(ctx, 'brain'); w.write('src/c.ts', `${lines('k', ctx.seed)}\nexport const slot = 0;\n`); w.commit('base'); w.push('main');
      w.branch('pr/9', 'main'); w.write('src/c.ts', `${lines('k', ctx.seed)}\nexport const prSide = 3;\n`); w.commit('feat: pr side'); w.push('pr/9');
      w.branch('main', 'main'); w.git(['reset', '-q', '--hard', 'origin/main']); w.write('src/c.ts', `${lines('k', ctx.seed)}\nexport const mainSide = 2;\n`); w.commit('main side'); w.push('main');
      cloneLand(w);
      const brains = loadSmartMergeGraphPolicy().llm.brains;
      const { b, f } = boundaries(w, { 9: 'pr/9' }, { brain: (name) => {
        if (name === brains[0]) return null;
        if (name === brains[1]) return async () => { throw new Error('provider 529 overloaded'); };
        return async (_p, text) => unionResolve(text);
      } });
      const r = await run(ctx, w, 9, b);
      ctx.recorder.event('brain-fallback', { outcome: r.outcome, calls: f.brainCalls, resolutions: r.resolutions });
      if (r.outcome !== 'merged' || r.resolutions.find((x) => x.type === 'llm')?.brain !== brains[2]) return fail('brain fallback did not reach the next brain', { r, calls: f.brainCalls });
      return { ok: true };
    },
  },
  {
    id: 'SMART-MERGE-LLM-RETRY',
    title: 'verify RED after the LLM → the retry re-merges without rerere and the brain resolves again (live #42378)',
    async run(ctx) {
      const w = makeWorld(ctx, 'retry'); w.git(['config', 'rerere.enabled', 'true']);
      w.write('src/c.ts', `${lines('k', ctx.seed)}\nexport const slot = 0;\n`); w.commit('base'); w.push('main');
      w.branch('pr/15', 'main'); w.write('src/c.ts', `${lines('k', ctx.seed)}\nexport const prSide = 3;\n`); w.commit('feat: pr side'); w.push('pr/15');
      w.branch('main', 'main'); w.git(['reset', '-q', '--hard', 'origin/main']); w.write('src/c.ts', `${lines('k', ctx.seed)}\nexport const mainSide = 2;\n`); w.commit('main side'); w.push('main');
      cloneLand(w); w.git(['config', 'rerere.enabled', 'true'], w.land);
      const { b, f } = boundaries(w, { 15: 'pr/15' }, { verdict: (n) => (n === 1 ? 'red' : 'green') });
      const r = await run(ctx, w, 15, b);
      const calls = f.brainCalls.filter((c) => !c.endsWith(':unavailable')).length;
      ctx.recorder.event('llm-retry', { outcome: r.outcome, calls, checks: f.checks, path: r.path.join('>') });
      if (r.outcome !== 'merged' || calls !== 2 || f.checks !== 2 || !r.path.includes('after-red') || r.path.filter((p) => p === 'merge').length !== 2)
        return fail('the retry did not re-resolve the conflict', { r, calls, checks: f.checks });
      return { ok: true };
    },
  },
  {
    id: 'SMART-MERGE-HOT-FILE-SERIALIZE',
    title: 'a hot file with 3 PRs merges one at a time (the others queue, then merge)',
    async run(ctx) {
      const w = makeWorld(ctx, 'hot'); w.write('src/hot.ts', `${lines('h', 9)}\n`); w.commit('base'); w.push('main');
      for (const n of [11, 12, 13]) { w.branch(`pr/${n}`, 'origin/main'); w.write(`src/hot.ts`, `${lines('h', 9)}\nexport const pr${n} = ${n};\n`); w.commit(`feat: ${n}`); w.push(`pr/${n}`); }
      w.branch('main', 'origin/main'); w.write('src/other.ts', `${lines('o', 2)}\n`); w.commit('main: other'); w.push('main');
      cloneLand(w);
      const env = envOf(w); mkdirSync(env.landDir, { recursive: true });
      // the ledger already saw src/hot.ts conflict in 3 runs inside the window → ARG hot-file-serialize fires
      for (let i = 0; i < 3; i++) appendFileSync(join(env.landDir, 'smart-merge.jsonl'), `${JSON.stringify({ at: Date.now() - 60_000, pr: 900 + i, outcome: 'merged', conflictFiles: ['src/hot.ts'], resolutions: [{ type: 'llm', ok: true }] })}\n`);
      const prs = { 11: 'pr/11', 12: 'pr/12', 13: 'pr/13' };
      const { b } = boundaries(w, prs, { delayMs: 20 });
      const wave = await Promise.all([11, 12, 13].map((n) => run(ctx, w, n, b)));
      const merged1 = wave.filter((r) => r.outcome === 'merged').map((r) => r.pr);
      const queued = wave.filter((r) => r.outcome === 'queued').map((r) => r.pr);
      const later: SmartMergeRunResult[] = [];
      for (const n of queued) later.push(await run(ctx, w, n, b));
      ctx.recorder.event('hot-serialize', { merged1, queued, later: later.map((r) => `${r.pr}:${r.outcome}`), fired: wave[0]?.adapt?.fired });
      if (merged1.length !== 1 || queued.length !== 2 || later.some((r) => r.outcome !== 'merged') || !wave.some((r) => r.adapt?.serialize.includes('src/hot.ts')))
        return fail('hot file runs were not serialized', { merged1, queued, later: later.map((r) => r.outcome) });
      return { ok: true };
    },
  },
  {
    id: 'SMART-MERGE-INTENT-ASYNC',
    title: 'intent from DSP resolves an async conflict (main made need() async · the PR adds a call) — the brain reads it and awaits both',
    async run(ctx) {
      const w = makeWorld(ctx, 'intent');
      const head = `${lines('k', ctx.seed)}\nexport function need(n: number): number { return n; }\n`;
      w.write('src/organ.ts', `${head}export function use(): number { return need(1); }\n`); w.commit('base'); w.push('main');
      w.branch('pr/21', 'main'); w.write('src/organ.ts', `${head}export function use(): number { return need(1) + need(2); }\n`); w.commit('feat: use needs two'); w.push('pr/21');
      w.branch('main', 'main'); w.git(['reset', '-q', '--hard', 'origin/main']);
      w.write('src/organ.ts', `${lines('k', ctx.seed)}\nexport async function need(n: number): Promise<number> { return n; }\nexport async function use(): Promise<number> { return await need(1); }\n`);
      w.commit('feat: need is async — the organ reads the world ledger (#990)'); w.push('main');
      cloneLand(w);
      const want = 'export async function use(): Promise<number> { return (await need(1)) + (await need(2)); }';
      // the brain: with the DSP intent («need is async now») it awaits both · without it, it keeps the PR's sync call (drops main's line)
      const { b, f } = boundaries(w, { 21: 'pr/21' }, {
        brain: () => async (_p, text, _wt, c) => (c ?? '').includes('need() became async')
          ? text.replace(/<<<<<<<[\s\S]*?>>>>>>>[^\n]*\n?/, (hunk) => `${unionResolve(theirsOf(hunk)).trimEnd()}\n`.replace(/^export async function use\(\).*$/m, want)) : oursOnly(text),
        intent: () => [{ from: 'loop:dispatch@1', text: 'cell ELAN-ORGAN-WORLD: need() became async (reads the world ledger) — every caller awaits it' }],
      });
      const r = await run(ctx, w, 21, b);
      const merged = fileAt(w, w.remoteHead('pr/21'), 'src/organ.ts');
      ctx.recorder.event('intent-async', { outcome: r.outcome, intentFrom: r.intentFrom, asks: f.intentAsks.length, path: r.path.join('>') });
      if (r.outcome !== 'merged' || !merged.includes(want) || !merged.includes('export async function need') || f.intentAsks.length !== 1 || !r.intentFrom?.includes('loop:dispatch@1') || !r.path.includes('intent'))
        return fail('the DSP intent did not reach the brain', { r, merged, asks: f.intentAsks });
      return { ok: true };
    },
  },
  {
    id: 'SMART-MERGE-SUPERVISOR-SILENT',
    title: 'the supervisors stay silent past the bounded wait → the graph proceeds without intent and still resolves',
    async run(ctx) {
      const w = makeWorld(ctx, 'silent'); w.write('src/c.ts', `${lines('k', ctx.seed)}\nexport const slot = 0;\n`); w.commit('base'); w.push('main');
      w.branch('pr/22', 'main'); w.write('src/c.ts', `${lines('k', ctx.seed)}\nexport const prSide = 3;\n`); w.commit('feat: pr side'); w.push('pr/22');
      w.branch('main', 'main'); w.git(['reset', '-q', '--hard', 'origin/main']); w.write('src/c.ts', `${lines('k', ctx.seed)}\nexport const mainSide = 2;\n`); w.commit('main side'); w.push('main');
      cloneLand(w);
      const { b, f } = boundaries(w, { 22: 'pr/22' }, { intent: () => [] });
      const r = await run(ctx, w, 22, b);
      const wait = loadSmartMergeGraphPolicy().intent.waitS * 1000;
      ctx.recorder.event('supervisor-silent', { outcome: r.outcome, asks: f.intentAsks, path: r.path.join('>') });
      if (r.outcome !== 'merged' || f.intentAsks.length !== 1 || f.intentAsks[0]!.waitMs !== wait || r.intentFrom?.length || !r.path.includes('intent'))
        return fail('a silent supervisor blocked the merge', { r, asks: f.intentAsks });
      return { ok: true };
    },
  },
  {
    id: 'SMART-MERGE-OWNER-MAIN-WINS',
    title: 'the LLM still drops main lines → the owning supervisor says «main» → main wins the conflicting hunks, the PR keeps its other change · no card',
    async run(ctx) {
      const w = makeWorld(ctx, 'owner'); w.write('src/c.ts', `${lines('k', ctx.seed)}\nexport const slot = 0;\n${lines('t', 6)}\n`); w.commit('base'); w.push('main');
      w.branch('pr/23', 'main'); w.write('src/c.ts', `${lines('k', ctx.seed)}\nexport const prSide = 3;\n${lines('t', 6)}\nexport const prTail = 1;\n`); w.commit('feat: pr side'); w.push('pr/23');
      w.branch('main', 'main'); w.git(['reset', '-q', '--hard', 'origin/main']); w.write('src/c.ts', `${lines('k', ctx.seed)}\nexport const mainSide = 2;\n${lines('t', 6)}\n`); w.commit('main side'); w.push('main');
      cloneLand(w);
      const before = w.remoteHead('pr/23');
      const { b, f } = boundaries(w, { 23: 'pr/23' }, { brain: () => async (_p, text) => oursOnly(text), intent: () => [], owner: () => ({ from: 'seat:TC', text: 'main — the slot belongs to main now' }) });
      const r = await run(ctx, w, 23, b);
      const after = w.remoteHead('pr/23');
      const merged = fileAt(w, after, 'src/c.ts');
      ctx.recorder.event('owner-main', { outcome: r.outcome, owner: r.owner, path: r.path.join('>'), cards: f.cards.length });
      if (r.outcome !== 'merged' || after === before || f.ownerAsks !== 1 || f.cards.length !== 0 || !r.path.includes('side') || !merged.includes('mainSide') || merged.includes('prSide') || !merged.includes('prTail')
        || !r.resolutions.some((x) => x.type === 'owner:main' && x.brain === 'seat:TC'))
        return fail('the owner\'s «main» verdict was not applied', { r, merged });
      return { ok: true };
    },
  },
  {
    id: 'SMART-MERGE-OWNER-SILENT-CARD',
    title: 'the LLM drops main lines and the owner stays silent → autopsy → 👑 card last (asked before the card)',
    async run(ctx) {
      const w = makeWorld(ctx, 'ownersilent'); w.write('src/c.ts', `${lines('k', ctx.seed)}\nexport const slot = 0;\n`); w.commit('base'); w.push('main');
      w.branch('pr/24', 'main'); w.write('src/c.ts', `${lines('k', ctx.seed)}\nexport const prSide = 3;\n`); w.commit('feat: pr side'); w.push('pr/24');
      w.branch('main', 'main'); w.git(['reset', '-q', '--hard', 'origin/main']); w.write('src/c.ts', `${lines('k', ctx.seed)}\nexport const mainSide = 2;\n`); w.commit('main side'); w.push('main');
      cloneLand(w);
      const before = w.remoteHead('pr/24');
      const { b, f } = boundaries(w, { 24: 'pr/24' }, { brain: () => async (_p, text) => oursOnly(text), intent: () => [], owner: () => null });
      const r = await run(ctx, w, 24, b);
      const ask = r.path.indexOf('ask-owner'); const card = r.path.indexOf('card');
      ctx.recorder.event('owner-silent', { outcome: r.outcome, owner: r.owner, path: r.path.join('>') });
      if (r.outcome !== 'card' || f.ownerAsks !== 1 || r.owner !== 'silent' || ask < 0 || card < ask || f.cards.length !== 1 || w.remoteHead('pr/24') !== before)
        return fail('the owner was not asked before the card', { r });
      return { ok: true };
    },
  },
  {
    id: 'SMART-MERGE-FIXUP',
    title: 'tsc red after a clean resolution → ONE follow-up edit (adapt to main\'s API) → green · no LLM retry',
    async run(ctx) {
      const w = makeWorld(ctx, 'fixup'); w.write('src/c.ts', `${lines('k', ctx.seed)}\nexport const slot = 0;\n`); w.commit('base'); w.push('main');
      w.branch('pr/25', 'main'); w.write('src/c.ts', `${lines('k', ctx.seed)}\nexport const prSide = 3;\n`); w.commit('feat: pr side'); w.push('pr/25');
      w.branch('main', 'main'); w.git(['reset', '-q', '--hard', 'origin/main']); w.write('src/c.ts', `${lines('k', ctx.seed)}\nexport const mainSide = 2;\n`); w.commit('main side'); w.push('main');
      cloneLand(w);
      const { b, f } = boundaries(w, { 25: 'pr/25' }, {
        verdict: (n) => (n === 1 ? 'red' : 'green'),
        fixup: (files) => files['src/c.ts'] !== undefined ? { 'src/c.ts': `${files['src/c.ts']!.trimEnd()}\nexport const adapted = true;\n` } : null,
      });
      const r = await run(ctx, w, 25, b);
      const merged = fileAt(w, w.remoteHead('pr/25'), 'src/c.ts');
      const calls = f.brainCalls.filter((c) => !c.endsWith(':unavailable')).length;
      ctx.recorder.event('fixup', { outcome: r.outcome, fixups: f.fixups, checks: f.checks, calls, path: r.path.join('>') });
      if (r.outcome !== 'merged' || f.fixups !== 1 || f.checks !== 2 || calls !== 1 || !r.path.includes('fixup') || !merged.includes('adapted') || !r.fixup)
        return fail('the follow-up edit did not bring the merge to green', { r, merged, calls });
      return { ok: true };
    },
  },
  {
    id: 'SMART-MERGE-ARG-SKIP-OWNER',
    title: 'ARG skip-llm (the resolver keeps failing) → the owning supervisor is asked, not the human card · «main» → merged without an LLM call',
    async run(ctx) {
      const w = makeWorld(ctx, 'argskip'); w.write('src/c.ts', `${lines('k', ctx.seed)}\nexport const slot = 0;\n`); w.commit('base'); w.push('main');
      w.branch('pr/26', 'main'); w.write('src/c.ts', `${lines('k', ctx.seed)}\nexport const prSide = 3;\n`); w.commit('feat: pr side'); w.push('pr/26');
      w.branch('main', 'main'); w.git(['reset', '-q', '--hard', 'origin/main']); w.write('src/c.ts', `${lines('k', ctx.seed)}\nexport const mainSide = 2;\n`); w.commit('main side'); w.push('main');
      cloneLand(w);
      const env = envOf(w); mkdirSync(env.landDir, { recursive: true });
      // the ledger saw the LLM fail in more runs than the llm-low-success rule's min_samples → ARG skip-llm fires
      const rule = loadSmartMergeGraphPolicy().arg.rules.find((r) => r.action === 'skip-llm')!;
      for (let i = 0; i < (rule.minSamples ?? 1); i++) appendFileSync(join(env.landDir, 'smart-merge.jsonl'), `${JSON.stringify({ at: Date.now() - 60_000, pr: 800 + i, outcome: 'card', conflictFiles: ['src/x.ts'], resolutions: [{ type: 'llm', ok: false }], resolver: loadSmartMergeGraphPolicy().llm.resolver })}\n`);
      const { b, f } = boundaries(w, { 26: 'pr/26' }, { intent: () => [], owner: () => ({ from: 'loop:train-manager@1', text: 'main' }) });
      const r = await run(ctx, w, 26, b);
      const merged = fileAt(w, w.remoteHead('pr/26'), 'src/c.ts');
      const calls = f.brainCalls.filter((c) => !c.endsWith(':unavailable')).length;
      ctx.recorder.event('arg-skip-owner', { outcome: r.outcome, fired: r.adapt?.fired, calls, path: r.path.join('>') });
      if (r.outcome !== 'merged' || !r.adapt?.skipLlm || calls !== 0 || f.ownerAsks !== 1 || f.cards.length !== 0 || !merged.includes('mainSide') || !r.path.includes('ask-owner'))
        return fail('ARG skip-llm did not hand the conflict to the owner', { r, calls });
      return { ok: true };
    },
  },
  {
    id: 'SMART-MERGE-MAIN-MOVES-DISJOINT',
    title: 'main moves on files the PR never touches → the verified merge is pushed as it is (no chase · live #42405)',
    async run(ctx) {
      const w = makeWorld(ctx, 'disjoint'); base(w, ctx.seed);
      w.branch('pr/27', 'main'); w.write('src/a.ts', `${lines('a', 2)}\n`); w.commit('feat: a'); w.push('pr/27');
      w.branch('main', 'main'); w.write('src/b.ts', `${lines('m', 2)}\n`); w.commit('main: b'); w.push('main');
      const first = w.remoteHead('main');
      cloneLand(w);
      const { b, f } = boundaries(w, { 27: 'pr/27' }, { onCheck: (n) => {
        if (n !== 1) return;
        w.branch('main', 'origin/main'); w.git(['pull', '-q', '--ff-only', 'origin', 'main']); w.write('src/late.ts', `${lines('late', 2)}\n`); w.commit('main: late'); w.push('main');
      } });
      const r = await run(ctx, w, 27, b);
      const rc = r.receiptPath ? JSON.parse(readFileSync(r.receiptPath, 'utf8')) as { main: string } : null;
      ctx.recorder.event('main-moves-disjoint', { outcome: r.outcome, merges: r.path.filter((p) => p === 'merge').length, checks: f.checks });
      if (r.outcome !== 'merged' || r.path.filter((p) => p === 'merge').length !== 1 || f.checks !== 1 || rc?.main !== first || !fileAt(w, w.remoteHead('pr/27'), 'src/b.ts'))
        return fail('a disjoint main move made the graph chase main', { r, rc, first });
      return { ok: true };
    },
  },
];
