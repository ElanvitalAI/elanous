// SIM-WORLD supervisors · REPAIR-LANE (landing-heal · 대표 12-01 08:5x «수리 레인 · 새너타이징» · 09:0x «그림자 없이 시뮬에서 충분한
// 검증을 하고 바로 실가동»). A REAL git world per seed (bare origin · an author clone · the land clone the lane runs in).
//
// Main world (7 PRs from the same old main; main then moves 4 commits):
//   S1 stale ⊕ an import line both sides changed → import union → its OWN line changed → focused test of src/shared.ts (④)
//   S2 stale ⊕ edits src/retired/old.ts that main deleted → main's deletion wins (retired = delete-only)
//   S3 stale only (no conflict) (①)
//   S4 stale ⊕ gen/index.txt both sides regenerated → main's copy ⊕ the generator re-derives it (③)
//   R1 · R2 add a key each to the registry JSON main also appended to · refused twice before → registry merge by key (②)
//   X1 changes an existing registry key main changed differently → semantic → rework case · no writer → DSP (⑤)
// Expected (literals · rule 11 — counted from how the world is built): tick 1 repairs S1 S2 S3 S4 R1 R2 · X1 rework · lands
// S1 S2 S3 S4 R1 · R2 refused (R1 moved the registry) · tick 2 repairs R2 again → lands · repaired rows 7 · landed 6 · rework 1 ·
// focused runs 1 (S1) · DSP case 1 · every repair is a plain push (the old head is an ancestor of the new) · X1 off the land line.
// Edge scenes (both engines · every seed): ⑥⑧ focused RED 3× → nothing pushed each time → unrepairable → off the land line ·
// ⑦ a hand pushes while the lane repairs → no overwrite (transient) → the next tick repairs the hand's head · ⑨ per-tick cap.
// Engines: legacy = the kit functions in order (selectTargets → repairPr → appendRepairRow · landExcluded) · graph = the real
// land-side run (src/land-graph/repair-run.ts repairRun: ledgers · writer notice · rework case through kit/incident · board).
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { GitWorld } from '../../../kit/smart-merge/fixture.js';
import { appendRepairRow, landExcluded, readRepairRows, repairPr, selectTargets, type RepairOutcome, type RepairPolicy, type Target } from '../../../kit/smart-merge/repair-lane.js';
import { appendLedger, readLedger, type PrInfo } from '../../../land-graph/land-graph.js';
import { repairRun } from '../../../land-graph/repair-run.js';
import { parseIncidentPolicy } from '../../../land-graph/refusal-incident.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = Date.parse('2026-12-01T00:00:00.000Z');
const MIN = 60_000;
const J = 'src/reg/registry.json';
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
// scene policy (literals · small numbers so the scenes cross them — not policy.yaml)
// 출처: #41190 scene literals
const POLICY: RepairPolicy = {
  refusalsMin: 1, refusalsMinByClass: {}, windowH: 2, staleBehind: 3, perTickMax: 10, maxFailures: 3,
  takeMain: ['gen/**'], mainDeletionWins: ['src/retired/**'], mainWinsKeys: {},
  generators: [{ name: 'gen-index', when: ['gen/**'], run: ['gen-index'] }], fix: [], reworkOwnerFallback: 'DSP',
  parallel: 1, focusedRoute: 'test-run', landWaitAlarmPerCap: 3,
};
const INCIDENT = parseIncidentPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/loop-agents/land-steward/policies.yaml'), 'utf8'));

const regText = (es: ReadonlyArray<readonly [string, string]>) => `{\n${es.map(([k, v]) => `  "${k}": "${v}"`).join(',\n')}\n}\n`;
/** The scene generator: gen/index.txt = every file under src/own, sorted. */
function genIndex(dir: string): string {
  let names: string[] = [];
  try { names = readdirSync(join(dir, 'src/own')).sort().map(n => `src/own/${n}`); } catch { names = []; }
  return `${names.join('\n')}\n`;
}

interface Pr { name: string; number: number; branch: string; head: string; seat: string | null }
interface World { seed: number; w: GitWorld; state: string; prs: Map<string, Pr>; posts: Array<{ to: string; body: string }>; focused: string[][]; trace: string[]; tick: number; red: boolean; landed: Set<string>; policy: RepairPolicy }

function prInfo(x: Pr, landed = false): PrInfo {
  return { number: x.number, head: x.head, base: 'main', draft: false, state: landed ? 'MERGED' : 'OPEN', title: `${x.name} change`, author: 'sim', files: [], headRef: x.branch,
    ...(x.seat ? { body: `작성: ${x.seat}` } : {}) };
}
function makeWorld(seed: number): World {
  const pre: Array<[string, string]> = Array.from({ length: 3 + (seed % 3) }, (_, i) => [`K${i}-S${seed}`, `v${i}`]);
  const w = new GitWorld({
    'src/shared.ts': "import { a } from './x.js';\nexport const v = a;\n",
    'src/shared.test.ts': "import { v } from './shared.js';\n",
    'src/retired/old.ts': 'export const old = 1;\n',
    [J]: regText(pre), 'gen/index.txt': '\n', 'README.md': `seed ${seed}\n`,
  });
  const state = mkdtempSync(join(tmpdir(), 'repair-lane-state-'));
  return { seed, w, state, prs: new Map(), posts: [], focused: [], trace: [], tick: 0, red: false, landed: new Set(), policy: POLICY };
}
function addPr(x: World, name: string, number: number, files: Record<string, string>, seat: string | null, from = 'main', remove?: string): Pr {
  const branch = `sim/${name.toLowerCase()}-s${x.seed}`;
  x.w.checkout(branch, from);
  if (remove) x.w.a(['rm', '-q', remove]);
  x.w.write(files);
  const head = x.w.commit(`${name} change`);
  x.w.a(['push', '-q', 'origin', branch]);
  const p = { name, number, branch, head, seat };
  x.prs.set(name, p);
  return p;
}
const moveMain = (x: World, files: Record<string, string>, msg: string, remove?: string): string => {
  x.w.a(['fetch', '-q', 'origin']); x.w.checkout('main'); x.w.a(['reset', '-q', '--hard', 'origin/main']);
  if (remove) x.w.a(['rm', '-q', remove]);
  x.w.write(files); const h = x.w.commit(msg); x.w.a(['push', '-q', 'origin', 'main']); return h;
};
const fetchLand = (x: World) => { x.w.l(['fetch', '-q', '--prune', 'origin', '+refs/heads/*:refs/remotes/origin/*']); };
const behind = (x: World) => (head: string): number | null => { const r = x.w.landRun(['rev-list', '--count', `${head}..origin/main`]); return r.status === 0 ? Number(r.stdout.trim()) : null; };

/** The land command stand-in: merge --no-ff the PR head onto origin main · a conflict → one `refused merge-conflict` row. */
function land(x: World, p: Pr): boolean {
  fetchLand(x);
  x.w.l(['checkout', '-q', '--detach', 'origin/main']);
  const m = x.w.landRun(['-c', 'user.name=t', '-c', 'user.email=t@t', 'merge', '--no-ff', '--no-edit', '-m', `land #${p.number}`, p.head]);
  if (m.status !== 0) {
    x.w.landRun(['merge', '--abort']);
    appendLedger(x.state, { at: new Date(T0 + x.tick * 30 * MIN).toISOString(), pr: p.number, head: p.head, mode: 'live', event: 'refused', cls: 'merge-conflict', why: 'sim land conflict' });
    x.trace.push(`refused #${p.number}`);
    return false;
  }
  x.w.l(['push', '-q', 'origin', 'HEAD:refs/heads/main']);
  appendLedger(x.state, { at: new Date(T0 + x.tick * 30 * MIN).toISOString(), pr: p.number, head: p.head, mode: 'live', event: 'landed' });
  x.trace.push(`landed #${p.number}`);
  return true;
}

function doRepair(x: World, t: Target, hook?: () => void): RepairOutcome {
  return repairPr({ repo: x.w.land, pr: t.pr, head: t.head, branch: t.branch, lockDir: x.w.lockDir, handBusyCheck: () => null,
    stillOpen: () => { hook?.(); return true; } }, x.policy, {
    exec: (argv, cwd) => { if (argv[0] !== 'gen-index') return { ok: false, out: 'unknown' }; writeFileSync(join(cwd, 'gen/index.txt'), genIndex(cwd)); return { ok: true, out: '' }; },
    focused: (_wt, files) => { x.focused.push([...files]); return x.red ? { ok: false, why: '1 fail' } : { ok: true, why: '' }; },
  });
}

/** One repair-lane tick (engine) → outcomes · the PR heads follow the pushes. */
async function laneTick(x: World, engine: 'legacy' | 'graph', hook?: (t: Target) => void): Promise<RepairOutcome[]> {
  fetchLand(x);
  const now = new Date(T0 + x.tick * 30 * MIN);
  const open = [...x.prs.values()].filter(p => !x.landed.has(p.name)).map(p => prInfo(p));
  let outs: RepairOutcome[];
  if (engine === 'graph') {
    outs = (await repairRun({ stateRoot: x.state, now, prs: open, policy: x.policy, incident: INCIDENT, behind: behind(x),
      repair: t => doRepair(x, t, hook ? () => hook(t) : undefined), post: (to, body) => { x.posts.push({ to, body }); } })).outcomes;
  } else {
    const sel = selectTargets({ prs: open.map(p => ({ number: p.number, head: p.head, branch: p.headRef ?? null })), landRows: readLedger(x.state),
      triage: [], repairRows: readRepairRows(x.state), behind: behind(x), policy: x.policy, nowMs: now.getTime() });
    outs = [];
    for (const t of sel.targets) {
      const o = doRepair(x, t, hook ? () => hook(t) : undefined);
      outs.push(o);
      appendRepairRow(x.state, { at: now.toISOString(), pr: o.pr, head: o.head, result: o.result, why: o.why, ...(o.newHead ? { newHead: o.newHead } : {}) });
    }
  }
  for (const o of outs) {
    x.trace.push(`${o.result} #${o.pr}`);
    const p = [...x.prs.values()].find(q => q.number === o.pr)!;
    if (o.result === 'repaired' && o.newHead) p.head = o.newHead;
  }
  return outs;
}
/** Land every open PR in PR order (the land graph's order) except what the repair lane took off the line. */
function landPass(x: World): void {
  const done = x.landed;
  const off = landExcluded(x.state, [...x.prs.values()].map(p => prInfo(p)), x.policy);
  for (const p of [...x.prs.values()].sort((a, b) => a.number - b.number)) {
    if (done.has(p.name)) continue;
    if (off.has(p.number)) { x.trace.push(`skip #${p.number}`); continue; }
    if (land(x, p)) done.add(p.name);
  }
}
const isAncestor = (x: World, a: string, b: string) => x.w.landRun(['merge-base', '--is-ancestor', a, b]).status === 0;

// ── main world ──────────────────────────────────────────────────────────────────────────────────────────────────────

async function mainScene(engine: 'legacy' | 'graph', seed: number): Promise<Record<string, unknown> | SimWorldScenarioOutcome> {
  const x = makeWorld(seed);
  const where = `seed ${seed} ${engine}`;
  try {
    const pre = JSON.parse(x.w.show('main', J)) as Record<string, string>;
    const preE = Object.entries(pre);
    const S1 = addPr(x, 'S1', 101, { 'src/shared.ts': `import { a, s${seed} } from './x.js';\nexport const v = a;\n`, 'src/own/s1.ts': 'export const s1 = 1;\n' }, 'HAND-01');
    const S2 = addPr(x, 'S2', 102, { 'src/retired/old.ts': 'export const old = 2;\n', 'src/own/s2.ts': 'export const s2 = 2;\n' }, 'HAND-02');
    const S3 = addPr(x, 'S3', 103, { 'src/own/s3.ts': 'export const s3 = 3;\n' }, 'HAND-03');
    const S4 = addPr(x, 'S4', 104, { 'src/own/s4.ts': 'export const s4 = 4;\n', 'gen/index.txt': 'src/own/s4.ts\n' }, 'HAND-04');
    const R1 = addPr(x, 'R1', 105, { [J]: regText([...preE, [`R1-S${seed}`, 'r1']]) }, 'HAND-05');
    const R2 = addPr(x, 'R2', 106, { [J]: regText([...preE, [`R2-S${seed}`, 'r2']]) }, 'HAND-06');
    const X1 = addPr(x, 'X1', 107, { [J]: regText(preE.map(([k, v], i) => [k, i === 0 ? 'x1-meaning' : v] as [string, string])) }, null);
    const old = new Map([...x.prs.values()].map(p => [p.name, p.head] as const));
    // main moves 4 commits: an import line · the retired file deleted · a registry append ⊕ key 0 changed · a regenerated index
    moveMain(x, { 'src/shared.ts': `import { a, m${seed} } from './x.js';\nexport const v = a;\n` }, 'main: import');
    moveMain(x, {}, 'main: retire classic', 'src/retired/old.ts');
    moveMain(x, { [J]: regText([...preE.map(([k, v], i) => [k, i === 0 ? 'main-meaning' : v] as [string, string]), [`M-S${seed}`, 'm']]) }, 'main: registry');
    moveMain(x, { 'src/own/m.ts': 'export const m = 1;\n', 'gen/index.txt': 'src/own/m.ts\n' }, 'main: gen');
    // R1 · R2 · X1 were refused twice on their heads before (the 08:40 shape) · S1–S4 are 4 commits behind (≥ stale 3)
    for (const p of [R1, R2, X1]) for (const k of [1, 2]) appendLedger(x.state, { at: new Date(T0 - k * 10 * MIN).toISOString(), pr: p.number, head: p.head, mode: 'live', event: 'refused', cls: 'merge-conflict', why: 'sim churn' });
    x.tick = 1; const t1 = await laneTick(x, engine); landPass(x);
    x.tick = 2; const t2 = await laneTick(x, engine); landPass(x);
    x.tick = 3; const t3 = await laneTick(x, engine);
    const rows = readRepairRows(x.state);
    const n = {
      tick1: t1.map(o => `${o.pr}:${o.result}`).join(','), tick2: t2.map(o => `${o.pr}:${o.result}`).join(','), tick3: t3.length,
      repaired: rows.filter(r => r.result === 'repaired').length, rework: rows.filter(r => r.result === 'rework').length,
      landed: readLedger(x.state).filter(r => r.event === 'landed').length, focused: x.focused.map(f => f.join('+')).join(','),
    };
    // order: refused twice first (R1 · R2 · X1), then the stale ones by PR number
    const want = { tick1: '105:repaired,106:repaired,107:rework,101:repaired,102:repaired,103:repaired,104:repaired', tick2: '106:repaired', tick3: 0,
      repaired: 7, rework: 1, landed: 6, focused: 'src/shared.test.ts' };
    if (JSON.stringify(n) !== JSON.stringify(want)) return fail('counts', `${where}: got ${JSON.stringify(n)} want ${JSON.stringify(want)}`);
    const trace = ['repaired #105', 'repaired #106', 'rework #107', 'repaired #101', 'repaired #102', 'repaired #103', 'repaired #104',
      'landed #101', 'landed #102', 'landed #103', 'landed #104', 'landed #105', 'refused #106', 'skip #107',
      'repaired #106', 'landed #106', 'skip #107'];
    if (x.trace.join(' | ') !== trace.join(' | ')) return fail('trace', `${where}:\n got  ${x.trace.join(' | ')}\n want ${trace.join(' | ')}`);
    // plain pushes only: every repaired PR's first head is an ancestor of its branch now · every repair commit carries the trailer
    fetchLand(x);
    for (const p of [S1, S2, S3, S4, R1, R2]) {
      if (!isAncestor(x, old.get(p.name)!, `origin/${p.branch}`)) return fail('no-force', `${where}: #${p.number} old head not an ancestor`);
      if (!x.w.l(['log', '-1', '--format=%B', `origin/${p.branch}`]).includes('Repair-Lane: landing-heal')) return fail('trailer', `${where}: #${p.number}`);
    }
    if (x.w.remoteHead(X1.branch) !== old.get('X1')) return fail('rework-untouched', `${where}: X1 branch moved`);
    // final main: retired file gone · import union · registry keys of both hands ⊕ main · gen index re-derived (no lost line)
    const main = (p: string) => x.w.show('main', p);
    if (x.w.landRun(['cat-file', '-e', 'origin/main:src/retired/old.ts']).status === 0) return fail('retired', `${where}: old.ts came back`);
    if (main('src/shared.ts') !== `import { a, m${seed}, s${seed} } from './x.js';\nexport const v = a;`) return fail('import', `${where}: ${main('src/shared.ts')}`);
    const reg = JSON.parse(main(J)) as Record<string, string>;
    if (reg[`R1-S${seed}`] !== 'r1' || reg[`R2-S${seed}`] !== 'r2' || reg[`M-S${seed}`] !== 'm' || reg[preE[0]![0]] !== 'main-meaning') return fail('registry', `${where}: ${JSON.stringify(reg)}`);
    // S4 was repaired (index re-derived = main's m ⊕ its own s4) before S1–S3 landed; their own index lines are their PRs' business
    if (main('gen/index.txt') !== ['src/own/m.ts', 'src/own/s4.ts'].join('\n')) return fail('gen', `${where}: ${main('gen/index.txt')}`);
    if (engine === 'graph') {
      // writer notices: one per repair push (7) · the rework case to DSP (no writer seat) naming #107
      const notices = x.posts.filter(p => p.body.startsWith('[수리 레인]'));
      if (notices.length !== 7 || notices.some(p => !/^HAND-0[1-6]$/.test(p.to))) return fail('notices', `${where}: ${JSON.stringify(notices.map(p => p.to))}`);
      const cases = x.posts.filter(p => p.to === 'DSP' && p.body.includes('#107'));
      if (cases.length !== 1) return fail('dsp-case', `${where}: ${JSON.stringify(x.posts.filter(p => !p.body.startsWith('[수리 레인]')).map(p => `${p.to}: ${p.body.slice(0, 120)}`))}`);
      const board = JSON.parse(readFileSync(join(x.state, 'land-graph', 'repair-lane.json'), 'utf8')) as Record<string, number>;
      if (board.repairedToday !== 7 || board.unrepairable !== 0 || board.rework !== 1 || board.waiting !== 0) return fail('board', `${where}: ${JSON.stringify(board)}`);
    }
    return { seed, engine, ...n };
  } finally { x.w.dispose(); rmSync(x.state, { recursive: true, force: true }); }
}

// ── edge scenes ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** ⑥⑧ focused RED 3× → nothing pushed each time → unrepairable → off the land line (no slot). */
async function redScene(engine: 'legacy' | 'graph', seed: number): Promise<string | null> {
  const x = makeWorld(seed); x.red = true;
  try {
    const P = addPr(x, 'P', 201, { 'src/shared.ts': `import { a, p${seed} } from './x.js';\nexport const v = a;\n` }, 'HAND-01');
    const head = P.head;
    for (let i = 0; i < 4; i++) moveMain(x, { 'src/shared.ts': `import { a, m${i} } from './x.js';\nexport const v = a;\n` }, `main ${i}`);
    const got: string[] = [];
    for (let t = 1; t <= 4; t++) { x.tick = t; got.push((await laneTick(x, engine)).map(o => o.result).join(',') || '-'); if (x.w.remoteHead(P.branch) !== head) return `tick ${t}: RED repair pushed`; }
    if (got.join(' ') !== 'red red red -') return `results ${got.join(' ')}`;
    const off = landExcluded(x.state, [prInfo(P)], x.policy);
    if (!off.get(201)?.includes('unrepairable')) return `not off the land line: ${JSON.stringify([...off])}`;
    if (x.focused.length !== 3) return `focused runs ${x.focused.length}`;
    return null;
  } finally { x.w.dispose(); rmSync(x.state, { recursive: true, force: true }); }
}

/** ⑦ a hand pushes while the lane repairs → the lane never overwrites (transient) → next tick repairs the hand's head. */
async function raceScene(engine: 'legacy' | 'graph', seed: number): Promise<string | null> {
  const x = makeWorld(seed);
  try {
    const P = addPr(x, 'P', 301, { 'src/own/p.ts': 'export const p = 1;\n' }, 'HAND-01');
    for (let i = 0; i < 3; i++) moveMain(x, { [`src/own/m${i}.ts`]: `export const m${i} = ${i};\n` }, `main ${i}`);
    let handHead = '';
    x.tick = 1;
    const r1 = await laneTick(x, engine, () => {
      if (handHead) return;
      x.w.checkout(P.branch); x.w.a(['reset', '-q', '--hard', `origin/${P.branch}`]); x.w.write({ 'src/own/p.ts': `export const p = ${seed};\n` });
      handHead = x.w.commit('hand: keep working'); x.w.a(['push', '-q', 'origin', P.branch]);
    });
    if (r1.map(o => o.result).join(',') !== 'transient') return `tick 1 ${r1.map(o => `${o.result}:${o.why}`).join(',')}`;
    if (x.w.remoteHead(P.branch) !== handHead) return 'the hand\'s push was overwritten';
    P.head = handHead; x.tick = 2;
    const r2 = await laneTick(x, engine);
    if (r2.map(o => o.result).join(',') !== 'repaired') return `tick 2 ${r2.map(o => `${o.result}:${o.why}`).join(',')}`;
    fetchLand(x);
    if (!isAncestor(x, handHead, `origin/${P.branch}`)) return 'the hand\'s commit is not inside the repaired head';
    return null;
  } finally { x.w.dispose(); rmSync(x.state, { recursive: true, force: true }); }
}

/** ⑨ per-tick cap: 5 stale PRs · cap 2 → 2 · 2 · 1 repairs over three ticks. */
async function capScene(engine: 'legacy' | 'graph', seed: number): Promise<string | null> {
  const x = makeWorld(seed);
  try {
    for (let i = 0; i < 5; i++) addPr(x, `C${i}`, 401 + i, { [`src/own/c${i}.ts`]: `export const c = ${i};\n` }, 'HAND-01');
    for (let i = 0; i < 3; i++) moveMain(x, { [`src/own/m${i}.ts`]: `export const m${i} = ${i};\n` }, `main ${i}`);
    x.policy = { ...POLICY, perTickMax: 2 };
    const got: number[] = [];
    for (let t = 1; t <= 4; t++) { x.tick = t; got.push((await laneTick(x, engine)).filter(o => o.result === 'repaired').length); }
    if (got.join(',') !== '2,2,1,0') return `repairs per tick ${got.join(',')}`;
    return null;
  } finally { x.w.dispose(); rmSync(x.state, { recursive: true, force: true }); }
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const engine = ctx.engine === 'graph' ? 'graph' : 'legacy';
  const rows: Array<Record<string, unknown>> = [];
  for (let k = 0; k < 5; k++) {
    const seed = ((ctx.seed + k - 1) % 5) + 1;
    const r = await mainScene(engine, seed);
    if ('ok' in r && r.ok === false) return r as SimWorldScenarioOutcome;
    for (const [name, f] of [['red', redScene], ['race', raceScene], ['cap', capScene]] as const) {
      const e = await f(engine, seed);
      if (e) return fail(name, `seed ${seed} ${engine}: ${e}`);
    }
    rows.push(r);
  }
  ctx.recorder.event('repair-lane', { engine, rows });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-LANE',
  title: 'landing-heal repair lane on a real git repo — 4 stale-base PRs (import union · retired deletion · stale only · generated index) ⊕ 2 registry PRs refused twice ⊕ 1 semantic → 6 repaired by plain push and landed (R2 repaired again after R1 lands) ⊕ 1 rework case to DSP · focused RED ×3 → nothing pushed → unrepairable off the land line · a hand pushing mid-repair is never overwritten · per-tick cap',
  run,
}];
