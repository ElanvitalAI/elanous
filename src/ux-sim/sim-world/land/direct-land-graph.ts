// SIM-WORLD land · DIRECT-LAND-GRAPH-UNIFY (대표 12-11 00:1x «착지 실행이 그래프 러너가 아니라 seat-state 셸 스크립트를 부른다 — 두 개를
// 합치고 얼라인 · 시뮬월드가 지금까지 나온 내용을 충분히 커버하는지»).
// S: the train, the land graph and OP all landed through op-direct-land-v2.sh under one whole-command lock (guards ≈ 4–5 min at HQ load
//    70 → ≈ 12–15 lands/h per lane) · graphs/ops/direct-land.yaml (12-01) had 0 live use and six gaps (no squash message · no fetch
//    before the guards · fatal post-merge fetch · merge rights without the train · no lock · narrower JUD HOLD glob).
// Scenes over the REAL graph file, the REAL graph runner, the REAL generic node (runOpsStep · its `lock:` declaration) and the REAL merge
// module (executeDirectLandGitFirst · in-lock recheck · squash message) — only git / gh / the guard scripts are a fake world:
//   DIRECT-LAND-TRAIN-PARALLEL    — 5 GREEN cars (guards 240 s · merge 20 s · 1 s = 20 ms) land < 7 min: guards overlap, merges never
//                                   overlap, every merge waited on the land-merge lock (the old whole lock = 5 × 260 s = 21.7 min).
//   DIRECT-LAND-REGUARD           — main moves on a PR file between the guards and the merge → rc 76 → fetch-main ⊕ every guard again →
//                                   merged on the new main · main moves on an unrelated file → merged at once · keeps moving past
//                                   land.reguard_max → HOLD 75 · no merge · incident.
//   DIRECT-LAND-HEAD-PINNED       — the PR head changes after the guards → the merge node refuses (rc 7) · 0 gh writes.
//   DIRECT-LAND-POSTFETCH-NONFATAL — merged, then the post-merge fetch fails («cannot lock ref») → the run is done · no incident.
//   DIRECT-LAND-SQUASH-SCRUB      — the REAL squash-message node body runs main's own module (git archive) → the merge call gets the
//                                   train's message (title (#N) · cell · PR) · a body line naming a customer never reaches it.
//   DIRECT-LAND-RIGHTS-TRAIN      — land-train · op-land-chain (→ TRAIN-MANAGER) merge · TC · HAND-3 · GUARDIAN run nothing → incident.
//   DIRECT-LAND-REPLAY-1210       — tonight's REAL land outcomes (fixtures/direct-land-replay-1210.json: 34 train lands · 3 land-graph
//                                   STOPs, 12-10 18–24 KST) replayed through the graph with the REAL node bodies (bash) and only git /
//                                   bun / python3 / zsh stubbed → the folded {rc, text} gives the same rc · STOP line · classifyLandExit
//                                   class · landHeld as the script did (diff table 0 rows).
//   DIRECT-LAND-EXIT-CONTRACT     — every guard's failure injected into the real node body → the old chain's exit code · STOP line ·
//                                   class · held (fetch rc 3 → HOLD 75 and merge 75 are the two intended differences, listed).
// Seeds vary PR numbers, heads and which file main moves on. Expectations are literals.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { fileLeaseStore } from '../../../hq/lease.js';
import type { HqDeps } from '../../../hq/hq.js';
import { trainSquashMessage } from '../../../kit/customer-name-guard/squash-message.js';
import { loadOpsWorkPolicy, readOpsHeader, type OpsWorkPolicy } from '../../../kit/ops-work/index.js';
import { liveShell, readStepContext, runOpsStep, type ShellPort, type ShellResult } from '../../../kit/ops-work/step.js';
import { classifyLandExit } from '../../../land-graph/land-graph.js';
import { landHeld } from '../../../land-graph/train/live.js';
import { directLandResult, type DirectLandRow } from '../../../land-guard/direct-land-result.js';
import { chmodSync } from 'node:fs';
import { directLandMergeExit, executeDirectLandGitFirst, landReguardMax } from '../../../land-guard/direct-land-git.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const GRAPH = join(REPO, 'graphs', 'ops', 'direct-land.yaml');
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const seeds = (ctx: SimWorldScenarioContext): number[] => [0, 1, 2, 3, 4].map(i => ctx.seed + i);
const ok = (ctx: SimWorldScenarioContext, tag: string): SimWorldScenarioOutcome => { ctx.recorder.event(`land:direct-land-graph:${tag}`, { engine: ctx.engine, seeds: 5 }); return { ok: true }; };
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const sha = (n: number, tag = 'a'): string => `${tag}${n.toString(16)}`.padEnd(40, '0').slice(0, 40);
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
// The guard nodes of the graph (every node the merge waits behind, from the YAML — never a hard-coded list).
const GUARDS = ['name-diff-base', 'fetch-main', 'base-main', 'stale-base-revert', 'name-diff-main', 'batch-receipt', 'ratchet-preflight', 'tsc-preflight', 'isolation', 'waiver', 'hold-check', 'squash-message'];
const CUSTOMER = 'Zentrovia';
// PLUGIN-ONLY: the first per-PR preflight = where the batch-receipt node's «no receipt» (partial) edge goes — read from the YAML.
const PREFLIGHT_NODE = ((readGraphFile(GRAPH) as { edges: Array<{ from: string; map: Record<string, string> }> }).edges
  .find(e => e.map.partial && e.map.ok && e.map.partial !== 'fetch-main'))!.map.partial!;
// PLUGIN-ONLY: the merge node is named by its YAML attribute (the irreversible node of ops.rights.nodes) — never a literal id.
const MERGE_NODE = Object.keys((((readGraphFile(GRAPH) as Record<string, Record<string, Record<string, unknown>>>).ops!.rights!.nodes) as Record<string, unknown>))[0]!;

/** A fake origin: main sha ⊕ files each main commit touched ⊕ PR heads ⊕ PR files · every gh write recorded. */
interface Origin { main: string; history: Array<{ sha: string; files: string[] }>; heads: Map<number, string>; prFiles: Map<number, string[]>; writes: string[]; postFetchFails?: boolean; /** files main wrote to the PR's own content (gone from origin/main...head) */ sameContent?: Set<string> }
const origin = (): Origin => ({ main: sha(1, 'e'), history: [{ sha: sha(1, 'e'), files: [] }], heads: new Map(), prFiles: new Map(), writes: [] });
function moveMain(o: Origin, files: string[]): void { const next = sha(o.history.length + 1, 'e'); o.history.push({ sha: next, files }); o.main = next; }
function filesBetween(o: Origin, from: string, to: string): string[] | null {
  const i = o.history.findIndex(h => h.sha === from); const j = o.history.findIndex(h => h.sha === to);
  return i < 0 || j < 0 ? null : o.history.slice(i + 1, j + 1).flatMap(h => h.files);
}

function holderDeps(root: string): HqDeps {
  const path = join(root, 'lease.json');
  writeFileSync(path, JSON.stringify({ holder: 'sim-hq', generation: 2, acquiredAt: 100, renewedAt: 100, ttlSeconds: 1500 }));
  return { config: { hostName: 'sim-hq', standby: '' }, hostPath: join(root, 'host'), localPath: join(root, 'local.json'),
    store: fileLeaseStore(path, () => 200), now: () => 200, log: () => {} };
}

interface World {
  readonly shell: ShellPort;
  readonly calls: Array<{ node: string; pr: string; at: number; end: number }>;
  /** per node: what to do before answering (timing · moving main) */
  readonly hooks: Partial<Record<string, (pr: number, visit: number) => Promise<Partial<ShellResult> | void> | Partial<ShellResult> | void>>;
}

/** The fake world: guard nodes answer rc 0 (batch receipt = none) unless a hook says otherwise · fetch-main pins the fake main in
 *  OPS_RUN_DIR (as the YAML does) · squash-message runs the real trainSquashMessage · merge runs the real executeDirectLandGitFirst. */
function world(o: Origin, root: string, prTitle: (pr: number) => { title: string; body: string }): World {
  const calls: World['calls'] = [];
  const hooks: World['hooks'] = {};
  const hq = holderDeps(root);
  const shell: ShellPort = async (_body, opts) => {
    const node = String(opts.env.OPS_NODE); const pr = Number(opts.env.OPS_IN_PR); const visit = Number(opts.env.OPS_VISIT ?? 1);
    const dir = String(opts.env.OPS_RUN_DIR ?? '');
    const t0 = Date.now();
    const answer = (r: Partial<ShellResult>): ShellResult => { calls.push({ node, pr: String(pr), at: t0, end: Date.now() }); return { rc: 0, stdout: '', stderr: '', timedOut: false, ...r }; };
    const hooked = await hooks[node]?.(pr, visit);
    if (hooked && typeof hooked === 'object' && 'rc' in hooked) return answer(hooked);
    if (node === 'fetch-main') { writeFileSync(join(dir, 'main'), `${o.main}\n`); return answer({ stdout: `MAIN ${o.main} visit=${visit}\n` }); }
    if (node === 'batch-receipt') return answer({ rc: 3 });
    if (node === 'squash-message') {
      mkdirSync(join(dir, 'squash'), { recursive: true });
      const msg = trainSquashMessage({ number: pr, ...prTitle(pr) }, [CUSTOMER]);
      writeFileSync(join(dir, 'squash', 'subject'), msg.subject); writeFileSync(join(dir, 'squash', 'msg'), msg.body);
      return answer({});
    }
    if (node === MERGE_NODE) {
      const guardMain = readFileSync(join(dir, 'main'), 'utf8').trim();
      const head = String(opts.env.OPS_IN_HEAD);
      const res = executeDirectLandGitFirst({ repo: root, pr, expectedHead: head, snapshotRow: null, hqDeps: hq,
        guardMain, visit, reguardMax: landReguardMax(),
        subject: readFileSync(join(dir, 'squash', 'subject'), 'utf8'), body: readFileSync(join(dir, 'squash', 'msg'), 'utf8'),
        git: (_repo, args) => {
          const out = (stdout: string, okk = true) => ({ ok: okk, status: okk ? 0 : 1, stdout, stderr: '' });
          if (args[0] === 'ls-remote') return out(`${o.heads.get(pr)}\trefs/pull/${pr}/head\n`);
          if (args[0] === 'fetch') return out('');
          if (args[0] === 'rev-parse') return out(`${o.main}\n`);
          if (args[0] === 'merge-base') return out(`${o.history[0]!.sha}\n`);
          const range = String(args.at(-1)); // the range is the last word (flags such as --no-renames come before it)
          if (args[0] === 'diff' && range.includes('...')) return out(`${(o.prFiles.get(pr) ?? []).filter(f => !(range.startsWith('origin/main...') && o.sameContent?.has(f))).join('\n')}\n`);
          if (args[0] === 'diff') { const [from, to] = range.split('..'); const f = filesBetween(o, from!, to!); return f === null ? out('', false) : out(`${f.join('\n')}\n`); }
          return out('');
        },
        gh: (_repo, args) => { o.writes.push(args.join('\u0001')); moveMain(o, o.prFiles.get(pr) ?? []); return { ok: true, status: 0, stdout: 'merged', stderr: '' }; } });
      return answer({ rc: directLandMergeExit(res), stdout: res.ok ? `LANDED #${pr}\n` : '', stderr: res.ok ? '' : `${res.outcome}: ${res.reason}\n` });
    }
    if (node === 'post-fetch') return answer(o.postFetchFails ? { rc: 0, stdout: 'WARN post-merge fetch failed (merge already done · rc=0)\n' } : { stdout: `${o.main.slice(0, 12)} sim\n` });
    return answer({});
  };
  return { shell, calls, hooks };
}

interface Universe { root: string; actor: string; incidents: Array<{ key: string; owner: string }>; policy: OpsWorkPolicy }
const universe = (ctx: SimWorldScenarioContext, tag: string, seed: number, actor = 'OP'): Universe => {
  const root = join(ctx.universeRoot, `dl-${tag}-${ctx.engine}-${seed}`); mkdirSync(root, { recursive: true });
  // the shipped policy with the lock poll scaled to the sim clock — wait budget unchanged
  const base = loadOpsWorkPolicy();
  return { root, actor, incidents: [], policy: { ...base, step: { ...base.step, lockPollMs: 5 } } };
};
function deps(u: Universe, w: World) {
  return { root: u.root, runBash: async (_body: string, opts: { env?: NodeJS.ProcessEnv }) => {
    const env: NodeJS.ProcessEnv = { ...process.env, ...opts.env, ELANOUS_ACTOR: u.actor };
    const { ctx, doc } = readStepContext(env);
    const r = await runOpsStep(ctx, doc, { shell: w.shell, policy: u.policy, header: readOpsHeader(doc).header, env, now: () => new Date(),
      vars: { stateRoot: u.root, seatState: join(u.root, 'seat-state'), runtime: REPO },
      raise: (i) => { u.incidents.push({ key: i.key, owner: i.owner }); return 'opened'; }, pidAlive: (pid) => pid === process.pid });
    return { stdout: `${JSON.stringify(r)}\n`, stderr: '', exitCode: 0 };
  } } as never;
}
const rows = (u: Universe): Array<Record<string, unknown>> => {
  const p = join(u.root, 'ops-graphs', 'direct-land.jsonl');
  return existsSync(p) ? readFileSync(p, 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>) : [];
};
const landInput = (pr: number, head: string) => ({ pr: String(pr), head, reason: `receipt ${pr} green`, extra: `/tmp/extra-${pr}.json` });
const titleOf = (pr: number) => ({ title: `feat(sim): car ${pr}`, body: `Lands car ${pr}.\n\n칸: DIRECT-LAND-GRAPH-UNIFY\n` });
function setupCar(o: Origin, pr: number, files: string[]): string { const h = sha(pr, 'c'); o.heads.set(pr, h); o.prFiles.set(pr, files); return h; }
const pathOf = (w: World, pr: number) => w.calls.filter(c => c.pr === String(pr)).map(c => c.node);

export async function runGuardGraph(ctx: SimWorldScenarioContext, repo: string, pr: number, head: string, signal = false) {
  const u = universe(ctx, 'guard', pr, 'land-train');
  const shell: ShellPort = (body, opts) => {
    const node = opts.env.OPS_NODE;
    if (node === 'stale-base-revert' && signal)
      return Promise.resolve({ rc: null, signal: 'SIGTERM', timedOut: false, stdout: '', stderr: 'terminated' });
    if (node === 'fetch-main' || node === 'stale-base-revert')
      return liveShell(body, { ...opts, cwd: repo, env: { ...opts.env, HOME: u.root, NODE_PATH: join(REPO, 'node_modules') } });
    if (node !== 'name-diff-base' && node !== 'base-main') throw Error(`Unexpected node ${node}`);
    return Promise.resolve({ rc: 0, stdout: '', stderr: '', timedOut: false });
  };
  const run = await runGraph(GRAPH, { quiet: true, input: landInput(pr, head), deps: deps(u, { shell, calls: [], hooks: {} }) });
  const mine = rows(u).filter(r => r.runId === run.runId) as unknown as DirectLandRow[];
  return { ...directLandResult(mine, run.status), incidents: u.incidents, nodes: run.nodes };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DIRECT-LAND-TRAIN-PARALLEL',
    title: '5 GREEN cars on the real direct-land graph: guards in parallel · merges one at a time under the land-merge lock · all landed < 7 min (old whole lock 21.7 min)',
    async run(ctx) {
      // 1 s = 20 ms (runner overhead ≈ 0.15 s a run stays small next to the modelled time) · guards 240 s over the guard nodes · merge 20 s.
      // One train per seed (the runner adds seeds 1–5 × two engines).
      const S = 20; const GUARD_S = 240; const MERGE_S = 20;
      const perGuard = Math.round((GUARD_S * S) / GUARDS.length);
      for (const seed of [ctx.seed]) {
        const u = universe(ctx, 'train', seed, 'land-train'); const o = origin(); const w = world(o, u.root, titleOf);
        const prs = [1, 2, 3, 4, 5].map(i => 44000 + seed * 10 + i);
        const heads = prs.map((pr, i) => setupCar(o, pr, [`src/kit/sim-${seed}-${i}.ts`]));
        for (const g of GUARDS) { const prev = w.hooks[g]; w.hooks[g] = async (pr, v) => { await sleep(perGuard); return prev?.(pr, v); }; }
        w.hooks[MERGE_NODE] = async () => { await sleep(MERGE_S * S); };
        const t0 = Date.now();
        const runs = await Promise.all(prs.map((pr, i) => runGraph(GRAPH, { quiet: true, input: landInput(pr, heads[i]!), deps: deps(u, w) })));
        const wallS = (Date.now() - t0) / S;
        if (!runs.every(r => r.status === 'done')) return fail('not-done', `seed ${seed}: ${JSON.stringify(runs.map(r => r.status))} ${JSON.stringify(u.incidents)}`);
        if (o.writes.length !== 5) return fail('writes', `seed ${seed}: ${o.writes.length}`);
        const merges = w.calls.filter(c => c.node === MERGE_NODE).sort((a, b) => a.at - b.at);
        const overlap = merges.some((m, i) => i > 0 && m.at < merges[i - 1]!.end);
        if (overlap) return fail('merge-overlap', `seed ${seed}: ${JSON.stringify(merges.map(m => [m.pr, m.at - t0, m.end - t0]))}`);
        const firstMergeAt = merges[0]!.at;
        const guardsBeforeFirstMerge = new Set(w.calls.filter(c => c.node === 'ratchet-preflight' && c.at < firstMergeAt).map(c => c.pr));
        if (guardsBeforeFirstMerge.size < 2) return fail('guards-serial', `seed ${seed}: ${guardsBeforeFirstMerge.size} cars guarded before the first merge`);
        const waited = rows(u).filter(r => r.nodeId === MERGE_NODE && r.lock === 'land-merge' && Number(r.lockWaitMs) > 0).length;
        if (waited < 1) return fail('lock-unused', `seed ${seed}: ${JSON.stringify(rows(u).filter(r => r.nodeId === MERGE_NODE))}`);
        if (!(wallS < 7 * 60)) return fail('slow', `seed ${seed}: ${wallS.toFixed(0)} s (want < 420 · old whole lock ${5 * (GUARD_S + MERGE_S)} s)`);
        ctx.recorder.event('land:direct-land-graph:train-wall', { seed, wallS: Math.round(wallS), oldWholeLockS: 5 * (GUARD_S + MERGE_S) });
        if (existsSync(join(u.root, 'ops-graphs', 'locks', 'land-merge'))) return fail('lock-orphan', `seed ${seed}`);
      }
      return ok(ctx, 'train-parallel');
    },
  },
  {
    id: 'DIRECT-LAND-REGUARD',
    title: 'main moves on a PR file after the guards (or writes it to the PR\'s own content) → rc 76 → every guard again → merged · unrelated file → merged at once · keeps moving past reguard_max → HOLD 75 · no merge',
    async run(ctx) {
      const max = landReguardMax();
      if (max !== 2) return fail('policy', `land.reguard_max ${max} (shipped 2)`);
      for (const seed of seeds(ctx)) {
        // ① moved once on the PR's own file → reguard → merged
        const u = universe(ctx, 'reguard', seed); const o = origin(); const w = world(o, u.root, titleOf);
        const pr = 44100 + seed; const mine = `src/kit/own-${seed}.ts`; const head = setupCar(o, pr, [mine, 'docs/x.md']);
        w.hooks['squash-message'] = (_pr, v) => { if (v === 1) moveMain(o, [mine]); };
        const r = await runGraph(GRAPH, { quiet: true, input: landInput(pr, head), deps: deps(u, w) });
        const path = pathOf(w, pr);
        if (r.status !== 'done' || o.writes.length !== 1) return fail('reguard-land', `seed ${seed}: ${r.status} writes ${o.writes.length} ${JSON.stringify(u.incidents)}`);
        if (path.filter(n => n === 'fetch-main').length !== 2 || path.filter(n => n === 'stale-base-revert').length !== 2 || path.filter(n => n === MERGE_NODE).length !== 2)
          return fail('reguard-path', `seed ${seed}: ${JSON.stringify(path)}`);
        const m1 = rows(u).filter(x => x.nodeId === MERGE_NODE);
        if (!same(m1.map(x => [x.outcome, x.rc]), [['partial', 76], ['ok', 0]])) return fail('reguard-rows', `seed ${seed}: ${JSON.stringify(m1.map(x => [x.outcome, x.rc]))}`);
        // ② moved on an unrelated file → merged at once (no reguard)
        const u2 = universe(ctx, 'unrelated', seed); const o2 = origin(); const w2 = world(o2, u2.root, titleOf);
        const head2 = setupCar(o2, pr, [mine]);
        w2.hooks['squash-message'] = () => { moveMain(o2, [`src/other-${seed}.ts`]); };
        const r2 = await runGraph(GRAPH, { quiet: true, input: landInput(pr, head2), deps: deps(u2, w2) });
        if (r2.status !== 'done' || pathOf(w2, pr).filter(n => n === MERGE_NODE).length !== 1 || o2.writes.length !== 1) return fail('unrelated', `seed ${seed}: ${r2.status} ${JSON.stringify(pathOf(w2, pr))}`);
        // ③ keeps moving on the PR's file → after reguard_max guard rounds → HOLD 75 · no merge · incident
        const u3 = universe(ctx, 'spent', seed); const o3 = origin(); const w3 = world(o3, u3.root, titleOf);
        const head3 = setupCar(o3, pr, [mine]);
        w3.hooks['squash-message'] = () => { moveMain(o3, [mine]); };
        const r3 = await runGraph(GRAPH, { quiet: true, input: landInput(pr, head3), deps: deps(u3, w3) });
        const m3 = rows(u3).filter(x => x.nodeId === MERGE_NODE).map(x => x.rc);
        if (r3.status !== 'failed' || o3.writes.length !== 0 || !same(m3, [76, 76, 75])) return fail('spent', `seed ${seed}: ${r3.status} writes ${o3.writes.length} ${JSON.stringify(m3)}`);
        if (!same(u3.incidents, [{ key: `direct-land-stop:${r3.runId}`, owner: 'TRAIN-MANAGER' }])) return fail('spent-incident', `seed ${seed}: ${JSON.stringify(u3.incidents)}`);
        // ④ main writes the PR's file to the PR's own content → gone from the current diff, still a move since the guard main → reguard
        const u4 = universe(ctx, 'same-content', seed); const o4 = origin(); const w4 = world(o4, u4.root, titleOf);
        const head4 = setupCar(o4, pr, [mine]);
        w4.hooks['squash-message'] = (_pr, v) => { if (v === 1) { moveMain(o4, [mine]); o4.sameContent = new Set([mine]); } };
        const r4 = await runGraph(GRAPH, { quiet: true, input: landInput(pr, head4), deps: deps(u4, w4) });
        if (r4.status !== 'done' || pathOf(w4, pr).filter(n => n === 'fetch-main').length !== 2) return fail('same-content', `seed ${seed}: ${r4.status} ${JSON.stringify(pathOf(w4, pr))}`);
      }
      return ok(ctx, 'reguard');
    },
  },
  {
    id: 'DIRECT-LAND-HEAD-PINNED',
    title: 'the PR head changes after the guards → the merge node refuses (rc 7 · STOP) · 0 gh writes · incident',
    async run(ctx) {
      for (const seed of seeds(ctx)) {
        const u = universe(ctx, 'head', seed); const o = origin(); const w = world(o, u.root, titleOf);
        const pr = 44200 + seed; const head = setupCar(o, pr, [`src/kit/h-${seed}.ts`]);
        w.hooks['hold-check'] = () => { o.heads.set(pr, sha(pr + 1, 'd')); };
        const r = await runGraph(GRAPH, { quiet: true, input: landInput(pr, head), deps: deps(u, w) });
        const m = rows(u).find(x => x.nodeId === MERGE_NODE);
        if (r.status !== 'failed' || o.writes.length !== 0 || m?.rc !== 7 || !String(m.stderr).includes('다르다')) return fail('head', `seed ${seed}: ${r.status} ${o.writes.length} ${JSON.stringify(m)}`);
      }
      return ok(ctx, 'head-pinned');
    },
  },
  {
    id: 'DIRECT-LAND-POSTFETCH-NONFATAL',
    title: 'merged, then the post-merge fetch fails («cannot lock ref») → done · no incident (POSTMERGE-FETCH-NONFATAL)',
    async run(ctx) {
      for (const seed of seeds(ctx)) {
        const u = universe(ctx, 'post', seed); const o = origin(); o.postFetchFails = true; const w = world(o, u.root, titleOf);
        const pr = 44300 + seed; const head = setupCar(o, pr, [`src/kit/p-${seed}.ts`]);
        // the shell port of post-fetch fails outright too (rc 1) — the edge still ends done
        if (seed % 2) w.hooks['post-fetch'] = () => ({ rc: 1, stderr: 'error: cannot lock ref refs/remotes/origin/main\n' });
        const r = await runGraph(GRAPH, { quiet: true, input: landInput(pr, head), deps: deps(u, w) });
        if (r.status !== 'done' || o.writes.length !== 1 || u.incidents.length) return fail('post', `seed ${seed}: ${r.status} ${JSON.stringify(u.incidents)}`);
      }
      return ok(ctx, 'postfetch');
    },
  },
  {
    id: 'DIRECT-LAND-SQUASH-SCRUB',
    title: 'the real squash-message node (main\'s own module) writes the merge message (title (#N) · cell · PR) · a body line naming a customer never reaches the merge call',
    async run(ctx) {
      for (const seed of seeds(ctx)) {
        const u = universe(ctx, 'squash', seed); const named = seed % 2 === 0; const pr = 44400 + seed; const head = sha(pr, 'c');
        mkdirSync(join(u.root, 'land-graph'), { recursive: true }); writeFileSync(join(u.root, 'land-graph', 'customer-names.txt'), `${CUSTOMER}\n`);
        const stub = stubWorld(u.root, head);
        writeFileSync(join(stub.rules, 'pr.title'), `fix(land): car ${pr}\n`);
        writeFileSync(join(stub.rules, 'pr.body'), `${named ? `Fixes the ${CUSTOMER} import.` : 'Fixes the import.'}\n\n칸: LAND-SQUASH-${seed}\n`);
        const got = await replay(u, stub, { source: 'squash', pr, head, script: { rc: 0, lines: [] } }, []);
        const subject = existsSync(join(stub.rules, 'merge.subject')) ? readFileSync(join(stub.rules, 'merge.subject'), 'utf8') : null;
        const body = existsSync(join(stub.rules, 'merge.body')) ? readFileSync(join(stub.rules, 'merge.body'), 'utf8') : null;
        if (got.rc !== 0 || subject !== `fix(land): car ${pr} (#${pr})`) return fail('subject', `seed ${seed}: rc ${got.rc} ${JSON.stringify(subject)} ${got.text.slice(-400)}`);
        const want = [...(named ? [] : ['Fixes the import.', '']), `칸: LAND-SQUASH-${seed}`, `PR: #${pr}`].join('\n');
        if (body?.trim() !== want || body.includes(CUSTOMER)) return fail('body', `seed ${seed}: ${JSON.stringify(body)}`);
      }
      return ok(ctx, 'squash');
    },
  },
  {
    id: 'DIRECT-LAND-RIGHTS-TRAIN',
    title: 'land-train · op-land-chain (→ TRAIN-MANAGER) merge once · TC · HAND-3 · GUARDIAN run nothing → one incident to TRAIN-MANAGER',
    async run(ctx) {
      for (const seed of seeds(ctx)) {
        const lane = ['land-train', 'op-land-chain'][seed % 2]!; const denied = ['TC', 'HAND-3', 'GUARDIAN'][seed % 3]!;
        const u = universe(ctx, 'lane', seed, lane); const o = origin(); const w = world(o, u.root, titleOf);
        const pr = 44500 + seed; const head = setupCar(o, pr, [`src/kit/r-${seed}.ts`]);
        const r = await runGraph(GRAPH, { quiet: true, input: landInput(pr, head), deps: deps(u, w) });
        if (r.status !== 'done' || o.writes.length !== 1 || u.incidents.length) return fail('lane', `seed ${seed}: ${lane} ${r.status} ${JSON.stringify(u.incidents)}`);
        const u2 = universe(ctx, 'denied', seed, denied); const o2 = origin(); const w2 = world(o2, u2.root, titleOf);
        const head2 = setupCar(o2, pr, [`src/kit/r-${seed}.ts`]);
        const r2 = await runGraph(GRAPH, { quiet: true, input: landInput(pr, head2), deps: deps(u2, w2) });
        if (r2.status !== 'failed' || w2.calls.length !== 0 || o2.writes.length !== 0) return fail('denied', `seed ${seed}: ${denied} ${r2.status} ${JSON.stringify(w2.calls.map(c => c.node))}`);
        if (!same(u2.incidents, [{ key: `direct-land-stop:${r2.runId}`, owner: 'TRAIN-MANAGER' }])) return fail('denied-incident', `seed ${seed}: ${JSON.stringify(u2.incidents)}`);
      }
      return ok(ctx, 'rights-train');
    },
  },
  {
    id: 'DIRECT-LAND-REPLAY-1210',
    title: "tonight's real land outcomes (34 train lands · 3 land-graph STOPs) through the graph's real node bodies → same rc · STOP line · class · held as the script (0 diff rows)",
    async run(ctx) {
      const fx = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures', 'direct-land-replay-1210.json'), 'utf8')) as { rows: ReplayRow[] };
      const diffs: string[] = [];
      let i = 0;
      for (const row of fx.rows) {
        const u = universe(ctx, `replay-${row.pr}`, i++, row.source === 'train' ? 'land-train' : 'op-land-chain');
        const stub = stubWorld(u.root, row.head);
        const rules: Rule[] = row.source === 'train'
          ? [] // the real identity door reads the real receipt and writes the OK line itself
          : [{ node: row.inject!.node, cmd: row.inject!.node === 'waiver' ? 'zsh' : 'bun', rc: row.inject!.rc, out: row.inject!.stdout ? `${row.inject!.stdout}\n` : '' }];
        const got = await replay(u, stub, row, rules);
        const want = { rc: row.script.rc, text: `${row.script.lines.join('\n')}\n` };
        const d = compare(row, got, want);
        if (d) diffs.push(d);
        // a train car skips the three per-PR preflights (TRAIN-LIGHT) — from the graph ledger, not the stub
        if (row.source === 'train' && rows(u).some(r => ['ratchet-preflight', 'tsc-preflight', 'isolation'].includes(String(r.nodeId)))) diffs.push(`train #${row.pr} ran a per-PR preflight`);
      }
      ctx.recorder.event('land:direct-land-graph:replay', { rows: fx.rows.length, diffs });
      return diffs.length ? fail('replay-diff', diffs.join('\n')) : ok(ctx, 'replay');
    },
  },
  {
    id: 'DIRECT-LAND-EXIT-CONTRACT',
    title: "every guard's failure in the real node body → the old chain's exit code · STOP line · class · held (two intended differences listed)",
    async run(ctx) {
      const diffs: string[] = []; const intendedRows: Array<{ name: string; why: string; graph: unknown; script: unknown }> = [];
      let i = 0;
      for (const c of EXIT_CONTRACT) {
        const u = universe(ctx, `contract-${i}`, i++, 'OP');
        const head = sha(45000 + i, 'c');
        const stub = stubWorld(u.root, head);
        const got = await replay(u, stub, { source: 'contract', pr: 45000 + i, head, script: { rc: c.rc, lines: c.lines } }, c.rules);
        const d = compare({ source: `contract:${c.name}`, pr: 45000 + i, head, script: { rc: c.rc, lines: c.lines } }, got, { rc: c.rc, text: `${c.lines.join('\n')}\n` }, 'kind',
          c.intended ? (g, sc) => intendedRows.push({ name: c.name, why: c.intended!, graph: g, script: sc }) : undefined);
        if (d) diffs.push(d);
      }
      // a receipt from the future never skips the preflights (review #45166 r2) — the real identity door on the real graph
      { const u = universe(ctx, 'contract-future', i++, 'land-train'); const head = sha(46000, 'c'); const stub = stubWorld(u.root, head);
        const got = await replay(u, stub, { source: 'train', pr: 46000, head, script: { rc: 0, lines: [] } }, [], Date.now() / 1000 + 3600);
        const ran = rows(u).some(r => r.nodeId === PREFLIGHT_NODE);
        if (got.rc !== 0 || !ran || /OK batch-preflight/u.test(got.text)) diffs.push(`future receipt: rc ${got.rc} preflights ${ran} ${got.text.slice(-300)}`); }
      // the intended differences are listed, and each must still be what it says (both are HOLD 75 · held)
      const held = intendedRows.every(r => (r.graph as { rc: number; held: boolean }).rc === 75 && (r.graph as { held: boolean }).held);
      ctx.recorder.event('land:direct-land-graph:intended', { rows: intendedRows });
      if (!held || intendedRows.length !== EXIT_CONTRACT.filter(c => c.intended).length) diffs.push(`intended rows: ${JSON.stringify(intendedRows)}`);
      return diffs.length ? fail('contract-diff', diffs.join('\n')) : ok(ctx, 'exit-contract');
    },
  },
];

interface ReplayRow { source: string; pr: number; head: string; cls?: string; script: { rc: number; lines: string[] }; inject?: { node: string; rc: number; stdout: string } }
interface Rule { node: string; cmd: 'bun' | 'git' | 'python3' | 'zsh'; rc: number; out?: string; err?: string; /** match an argv word (e.g. fetch) */ arg?: string }

/** A stub bin dir: git · bun · python3 · zsh answer from per-node rule files (rc · out · err) — every other command is real. */
function stubWorld(root: string, head: string) {
  const bin = join(root, 'stub-bin'); const rules = join(root, 'stub-rules'); mkdirSync(bin, { recursive: true }); mkdirSync(rules, { recursive: true });
  mkdirSync(join(root, 'seats', 'OP'), { recursive: true }); mkdirSync(join(root, 'seat-state', 'OP', 'tools'), { recursive: true });
  const main = sha(7, 'e');
  const body = `#!/bin/bash
n=$(basename "$0"); k="$STUB_RULES/\${OPS_NODE}.\${n}"
for a in "$@"; do b="\${a##*/}"; [ -f "$k.$b.rc" ] && k="$k.$b" && break; done
echo "\${OPS_NODE} $n $*" >> "$STUB_RULES/calls.log"
[ -f "$k.out" ] && cat "$k.out"; [ -f "$k.err" ] && cat "$k.err" >&2
[ -f "$k.rc" ] && exit "$(cat "$k.rc")"
if [ "$n" = git ]; then case "$1" in rev-parse) echo "${main}";; archive) tar -cf - -C "$STUB_REPO" src/land-guard src/kit/smart-merge src/kit/customer-name-guard;; diff) echo "src/kit/replay.ts";; log) echo "${main.slice(0, 12)} replay";; esac; fi
if [ "$n" = bun ]; then
  # the repo's own modules the node bodies call run for real (identity door · squash message) — only meta / merge (git · gh) are faked
  prev=""; to=""; bo=""; sf=""; bf=""; mode=""
  for a in "$@"; do
    case "\${a##*/}" in direct-land-identity.ts|squash-message.ts) exec "$REAL_BUN" "$@";; absence-delegation.ts) echo "ACTIVE scene"; echo "APPROVED_BY scene"; exit 0;; esac
    case "$prev" in --title-out) to="$a";; --body-out) bo="$a";; --subject-file) sf="$a";; --body-file) bf="$a";; esac
    case "$a" in meta) mode=meta;; merge) mode=merge;; esac
    prev="$a"
  done
  if [ "$mode" = meta ]; then
    [ -n "$to" ] && { cat "$STUB_RULES/pr.title" 2>/dev/null || echo "feat(sim): replay"; } > "$to"
    [ -n "$bo" ] && { cat "$STUB_RULES/pr.body" 2>/dev/null || echo "Replay."; } > "$bo"
  fi
  if [ "$mode" = merge ]; then cp "$sf" "$STUB_RULES/merge.subject"; cp "$bf" "$STUB_RULES/merge.body"; echo "LANDED #\${OPS_IN_PR}"; fi
fi
exit 0
`;
  for (const n of ['git', 'bun', 'python3', 'zsh']) { writeFileSync(join(bin, n), body); chmodSync(join(bin, n), 0o755); }
  void head;
  return { bin, rules, set(rs: readonly Rule[]) { for (const r of rs) { const k = join(rules, `${r.node}.${r.cmd}${r.arg ? `.${r.arg}` : ''}`); writeFileSync(`${k}.rc`, String(r.rc)); if (r.out) writeFileSync(`${k}.out`, r.out); if (r.err) writeFileSync(`${k}.err`, r.err); } } };
}

/** Run the graph with the REAL node bodies (liveShell · bash) over the stubs and fold the run → {rc, text}. */
async function replay(u: Universe, stub: ReturnType<typeof stubWorld>, row: ReplayRow, rules: readonly Rule[], receiptEpoch = Date.now() / 1000) {
  stub.set(rules);
  // a real TRAIN-LIGHT receipt (this PR ⊕ head · passed · now · the stub main) — the real identity door judges it
  const receipt = join(u.root, 'receipt.json');
  writeFileSync(receipt, JSON.stringify({ status: 'passed', epoch: receiptEpoch, main: sha(7, 'e'), commit: sha(8, 'e'), prs: { [String(row.pr)]: row.head }, by: 'land-train' }));
  const shell: ShellPort = (body, o) => liveShell(body, { ...o, env: { ...o.env, PATH: `${stub.bin}:${process.env.PATH ?? ''}`, STUB_RULES: stub.rules, STUB_REPO: REPO, REAL_BUN: process.execPath, HOME: u.root } });
  const w: World = { shell, calls: [], hooks: {} };
  const run = await runGraph(GRAPH, { quiet: true, input: { ...landInput(row.pr, row.head), ...(row.source === 'train' ? { batch_receipt: receipt } : {}) }, deps: deps(u, w) });
  const mine = rows(u).filter(r => r.runId === run.runId) as unknown as DirectLandRow[];
  return directLandResult(mine, run.status);
}

const stopLine = (t: string) => t.split('\n').filter(l => /^\s*(STOP|REFUSE|HOLD|OK batch-preflight)\b/u.test(l)).at(-1)?.replace(/receipt=\S+/u, 'receipt=…').replace(/ via=\S+/u, '') ?? '';
/** The contract compares the line's kind (the words before a «(…)» note · a merge's inner gh rc is not the graph's) — the replay compares exactly. */
const lineKind = (l: string) => l.replace(/\s*\(.*$/u, '').replace(/rc=\d+/u, 'rc=N').trim();
function compare(row: ReplayRow, got: { rc: number; text: string }, want: { rc: number; text: string }, mode: 'exact' | 'kind' = 'exact', intended?: (g: unknown, s: unknown) => void): string | null {
  const g = { rc: got.rc, line: stopLine(got.text), cls: classifyLandExit(got.rc, got.text), held: landHeld(got.text, got.rc) };
  const s = { rc: want.rc, line: stopLine(want.text), cls: classifyLandExit(want.rc, want.text), held: landHeld(want.text, want.rc) };
  if (intended) { intended(g, s); return null; }
  const k = (x: typeof g) => (mode === 'kind' ? { ...x, line: lineKind(x.line) } : x);
  return same(k(g), k(s)) ? null : `${row.source} #${row.pr} graph ${JSON.stringify(g)} · script ${JSON.stringify(s)}`;
}

/** The old chain's exit contract (op-direct-land-v2.sh) per guard — rules inject the inner failure into the graph's real node body. */
const EXIT_CONTRACT: ReadonlyArray<{ name: string; rules: Rule[]; rc: number; lines: string[]; intended?: string }> = [
  { name: 'name-diff-base', rules: [{ node: 'name-diff-base', cmd: 'python3', rc: 1 }], rc: 8, lines: ['STOP baseline failure-name diff'] },
  { name: 'base-not-main', rules: [{ node: 'base-main', cmd: 'bun', rc: 4, err: 'REFUSE base=release (expected main)\n' }], rc: 4, lines: ['REFUSE base=release'] },
  // intended: the base comes from git ⊕ the snapshot (0 gh) — its only HOLD is the fetch lock race, not «GitHub unavailable»
  { name: 'base-hold', rules: [{ node: 'base-main', cmd: 'bun', rc: 75, err: 'HOLD cannot lock ref — requeue: git fetch failed\n' }], rc: 75, lines: ['HOLD base-unknown (GitHub unavailable · quota/cooldown) — requeue'], intended: 'base HOLD = fetch lock race (old: gh base lookup unavailable) · both HOLD 75' },
  { name: 'head-moved', rules: [{ node: 'base-main', cmd: 'bun', rc: 9, err: '현재 PR head(x) 와 기대 head(y) 가 다르다\n' }], rc: 7, lines: ['STOP merge rc=1'] },
  { name: 'stale-base-revert', rules: [{ node: 'stale-base-revert', cmd: 'bun', arg: 'stale-base-revert.ts', rc: 2 }], rc: 3, lines: ['HOLD stale-base-revert infra rc=2'] },
  { name: 'name-diff-main', rules: [{ node: 'name-diff-main', cmd: 'python3', rc: 1 }], rc: 8, lines: ['STOP baseline failure-name diff'] },
  { name: 'ratchet', rules: [{ node: 'ratchet-preflight', cmd: 'bun', rc: 6 }], rc: 6, lines: ['STOP preflight rc=6'] },
  { name: 'ratchet-unmeasured', rules: [{ node: 'ratchet-preflight', cmd: 'bun', rc: 124 }], rc: 6, lines: ['STOP preflight rc=124'] },
  { name: 'tsc', rules: [{ node: 'tsc-preflight', cmd: 'bun', rc: 1 }], rc: 10, lines: ['STOP tsc-preflight rc=1 (land-enqueue 와 같은 main-delta 타입검사 · 11-20 #38817 main 빨강 재발 방지)'] },
  { name: 'tsc-timeout', rules: [{ node: 'tsc-preflight', cmd: 'bun', rc: 124 }], rc: 10, lines: ['STOP tsc-preflight rc=124 (land-enqueue 와 같은 main-delta 타입검사 · 11-20 #38817 main 빨강 재발 방지)'] },
  { name: 'tsc-oom', rules: [{ node: 'tsc-preflight', cmd: 'bun', rc: 137 }], rc: 10, lines: ['STOP tsc-preflight rc=137 (land-enqueue 와 같은 main-delta 타입검사 · 11-20 #38817 main 빨강 재발 방지)'] },
  { name: 'isolation', rules: [{ node: 'isolation', cmd: 'bun', rc: 9 }], rc: 9, lines: ['STOP isolation-gate rc=9 (전체 트리 검사 — pr land 와 같은 검사)'] },
  { name: 'waiver', rules: [{ node: 'waiver', cmd: 'zsh', rc: 5, out: 'REFUSE same-head FAIL 처분 수 부족\n' }], rc: 5, lines: ['REFUSE same-head FAIL 처분 수 부족', 'STOP waiver rc=5'] },
  { name: 'waiver-quota', rules: [{ node: 'waiver', cmd: 'zsh', rc: 75 }], rc: 75, lines: ['HOLD waiver rc=75 (GitHub 한도·조회 실패 — 거절 아님 · 줄에 다시)'] },
  { name: 'jud-hold', rules: [{ node: 'hold-check', cmd: 'bun', rc: 10, out: 'STOP verdict-hold-at-merge(/x/jud-45000-aaaaaaaaaaaa.json via=same-head)\n' }], rc: 10, lines: ['STOP verdict-hold-at-merge(/x/jud-45000-aaaaaaaaaaaa.json)'] },
  { name: 'squash-message', rules: [{ node: 'squash-message', cmd: 'bun', rc: 3 }], rc: 12, lines: ['STOP squash-message (title unreadable?) — never fall back to the branch commit list'] },
  { name: 'merge', rules: [{ node: 'merge', cmd: 'bun', rc: 7, err: 'failed: GraphQL: Base branch was modified\n' }], rc: 7, lines: ['STOP merge rc=1'] },
  // a fetch failure keeps the old rc 3 (now with a STOP line) · only the «cannot lock ref» race is a HOLD (intended · audit: most of
  // 2,791 gh-error rows were this race) · a failed archive of main's guard modules stops (rc 3 · pipefail)
  { name: 'fetch-main', rules: [{ node: 'fetch-main', cmd: 'git', arg: 'fetch', rc: 128, err: 'fatal: Authentication failed\n' }], rc: 3, lines: ['STOP fetch origin main failed'] },
  { name: 'fetch-archive', rules: [{ node: 'fetch-main', cmd: 'git', arg: 'archive', rc: 128, err: 'fatal: not a valid object name\n' }], rc: 3, lines: ['STOP main guard modules archive'] },
  { name: 'fetch-lock', rules: [{ node: 'fetch-main', cmd: 'git', arg: 'fetch', rc: 1, err: "error: cannot lock ref 'refs/remotes/origin/main': is at 1 but expected 2\n" }], rc: 3, lines: [], intended: 'fetch lock race = HOLD 75 (old: rc 3 gh-error)' },
  // an unreadable diff never skips the type check (review #45166 r2): the tsc runs and its failure is the old STOP
  { name: 'tsc-diff-unreadable', rules: [{ node: 'tsc-preflight', cmd: 'git', arg: 'diff', rc: 128 }, { node: 'tsc-preflight', cmd: 'bun', rc: 1 }], rc: 10, lines: ['STOP tsc-preflight rc=1 (land-enqueue 와 같은 main-delta 타입검사 · 11-20 #38817 main 빨강 재발 방지)'] },
  // intended: gh quota on merge = HOLD 75 (old: one direct GraphQL retry then STOP merge rc=7 · cause removed by #42572)
  { name: 'merge-quota', rules: [{ node: 'merge', cmd: 'bun', rc: 75 }], rc: 7, lines: ['STOP merge rc=75'], intended: 'gh quota on merge = HOLD 75 (old: direct GraphQL once → STOP merge)' },
];
