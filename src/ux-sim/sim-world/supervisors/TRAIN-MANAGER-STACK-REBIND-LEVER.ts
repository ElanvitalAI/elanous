// TRAIN-MANAGER-STACK-REBIND-LEVER — 스택 재결속 지렛대 (대표 12-17 20:0x «착지 30/h 향해 파이프라인별 용량 확장»). No shadow mode:
// the shipped self-breach door (selfBreachTick · shipped self-breach-levers.yaml ⊕ coordinator-authority.yaml) pulls the shipped
// TRAIN-MANAGER levers in order — land-order-pin · land-repair-lane · land-stack-rebind — on a temp universe.
// Fakes: the open-PR snapshot · the land ledger rows · the flow read · the clock · the smart-merge rebuild and the gh base edit (a fake
// GitHub world that records every call). Literal expectations (OPS-RULES 11).
//   REPLAY   12-17 20:2x KST measured (seat-state/OP/evidence/20261217/stack-waits-on-base.md): lands 23/h · the order pin and the
//            repair lane have nothing (both fail) → land-stack-rebind pulls:
//              MERGED   #47900 ← #47899 merged, retarget not done → rebuilt onto main ⊕ base main
//              CLOSED   #46440 ← #46115 closed unmerged (its last ledger head f7ebb9f6…) → solo onto main
//              STALLED  #46521 ← #46519 (head 63 h · merge-conflict) → solo onto main
//              STALLED  #46136 ← #46069 (head 94 h) → the dry run is a plain main MERGE (the parent's commits would ride) → rebuild goal,
//                       nothing pushed, base untouched
//            left: #46122 (base #46053 head 7.6 h · being worked) · #46141 (base #46079 held) · #46205 (base #45849 draft) · chain #47911
//            (base #47910 waits on its own base) · #47920 (base PR unknown) · #47930 (draft child)
//            undo file = every stacked PR's old base ⊕ head · after the pull the stack read again has 3 fewer stacked PRs (verify) ·
//            30 min later lands 31 → verified
//            the pull's own verify: each rebound PR's next land verdict is not waits-on-base (r1 m4) · the rebuild goal #46136 is handed on
//            for stack_stall_h — the next candidates get the turn (r1 should)
//            GATES: the rebound head is judged by the shipped land decide — the old head's receipt = stale-head · none = no-receipt
//   VERIFY   lands met but a rebound PR still waits on its base / has no verdict yet → unverified
//   BASE-CHECK  the base PR as GitHub has it must match (r1 m2): a held merged base · a closed chain · another head branch · unreadable
//            → no rebuild · no base edit
//   GIT      (r1 m1·m3) a REAL git world through the real smart-merge with the push guard: CLEAN own commit onto main pushed as a
//            fast-forward (base file not carried) · CARRIED a plain main merge carrying the base change refused · MOVED the base head
//            moving during the rebuild refused — origin untouched in both · MAIN-MOVES (r1c) main advances between the dry and the live
//            call: unrelated → the own commit pushed onto the NEW main · clashing → the live rebuild stops, nothing pushed
//   CAP      stack_rebind_per_pull 1 → only the merged one (merged · closed · stalled order)
//   STUCK    a rebuild pushed but the gh base edit refused → named STUCK with the hand command · no other PR touched
//   UNREADABLE  limits unreadable → the lever fails closed (no rebuild call) · nothing anywhere → one Rx row up to TC
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { refreshSync } from '../../../kit/smart-merge/api.js';
import { decide, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { loadElanLedgerPolicy, readRx, rxPath } from '../../../kit/elan-ledger/index.js';
import { readRuntimePins, putRuntimePin } from '../../../kit/lane-pins/index.js';
import { liveLandRepairPorts } from '../../../kit/elan-organ/rx-levers-bodies.js';
import { selfBreachTick, type FlowRead, type SelfLever } from '../../../kit/elan-organ/self-breach-act.js';
import { landStackRebindLever, liveStackRebindPorts, stackPushGuard, stackRebindPlan, trainSelfLevers, type OrderPinPorts, type StackMove, type StackRebindPorts } from '../../../kit/elan-organ/self-levers-train.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = new Date('2026-12-17T11:30:00.000Z'); // 20:30 KST
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const iso = (min: number) => at(min).toISOString();
const isoH = (h: number) => at(-h * 60).toISOString();
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const lands = (v: number): FlowRead => ({ kpi: 'train_throughput', dir: 'at_least', value: v, target: 30 });
const sha = (n: number | string) => String(n).padEnd(40, 'a').slice(0, 40);
type Pr = { number: number; head: string; base: string; draft: boolean; state: 'OPEN'; title: string; files: string[]; labels?: string[]; headRef?: string; crossRepo?: boolean };
const pr = (number: number, base: string, o: Partial<Pr> = {}): Pr => ({ number, head: sha(number), base, draft: false, state: 'OPEN', title: `[OP] PR ${number}`, files: [`src/f${number}.ts`], headRef: `op/b${number}`, ...o });
const wob = (min: number, child: number, why: string) => ({ at: iso(min), pr: child, head: sha(child), event: 'decision', action: 'wait', cls: 'waits-on-base', why });

/** 12-17 20:2x measured shapes (real PR numbers · ages from the evidence table). */
function replayWorld(): { prs: Pr[]; ledger: Record<string, unknown>[] } {
  const prs: Pr[] = [
    pr(47899, 'main', { headRef: 'op/b47899' }), // merged base: not in the open set — modelled by its ledger rows only
    pr(47900, 'op/b47899'),
    pr(46440, 'OP/booth-gen3d-text-1214'),
    pr(46519, 'main', { headRef: 'OP/cred-restore-false-success' }), pr(46521, 'OP/cred-restore-false-success'),
    pr(46069, 'main', { headRef: 'op/post-land-core-45642' }), pr(46136, 'op/post-land-core-45642'),
    pr(46053, 'main', { headRef: 'op/train-serve-shutdown-watchdog-a112dc82' }), pr(46122, 'op/train-serve-shutdown-watchdog-a112dc82'),
    pr(46079, 'main', { headRef: 'op/elan-sim-pack-judge-butler' }), pr(46141, 'op/elan-sim-pack-judge-butler'),
    pr(45849, 'main', { headRef: 'op/smartsec-green-signer-server-identity', draft: true }), pr(46205, 'op/smartsec-green-signer-server-identity'),
    pr(47909, 'main', { headRef: 'op/b47909' }), pr(47910, 'op/b47909'), pr(47911, 'op/b47910'),
    pr(47920, 'op/gone-branch'),
    pr(47929, 'main', { headRef: 'op/b47929' }), pr(47930, 'op/b47929', { draft: true }),
  ].filter(p => p.number !== 47899);
  const L: Record<string, unknown>[] = [
    { at: isoH(30), pr: 47899, head: sha(47899), event: 'landing' }, { at: isoH(29), pr: 47899, head: sha(47899), event: 'landed' },
    wob(-10, 47900, 'waits-on-base #47899 merged (op/b47899) — awaiting retarget to main'),
    { at: isoH(70), pr: 46115, head: 'f7ebb9f6d7224c1cf16d2b029984bd0122a08504', event: 'decision', action: 'refuse', cls: 'stale-head' },
    wob(-9, 46440, 'waits-on-base #46115 closed (unmerged · close candidate · base OP/booth-gen3d-text-1214)'),
    { at: isoH(63), pr: 46519, head: sha(46519), event: 'decision', action: 'wait', cls: 'no-receipt' },
    { at: isoH(6), pr: 46519, head: sha(46519), event: 'decision', action: 'skip', cls: 'merge-conflict', why: 'repair lane: semantic conflict — the author reworks' },
    wob(-8, 46521, 'waits-on-base #46519 (OP/cred-restore-false-success)'),
    { at: isoH(94), pr: 46069, head: sha(46069), event: 'decision', action: 'wait', cls: 'no-receipt' },
    { at: isoH(5), pr: 46069, head: sha(46069), event: 'decision', action: 'skip', cls: 'merge-conflict', why: 'repair lane: needs-rebuild' },
    wob(-7, 46136, 'waits-on-base #46069 (op/post-land-core-45642)'),
    { at: isoH(7.6), pr: 46053, head: sha(46053), event: 'decision', action: 'refuse', cls: 'pregate-red' },
    wob(-6, 46122, 'waits-on-base #46053 (op/train-serve-shutdown-watchdog-a112dc82)'),
    { at: isoH(80), pr: 46079, head: sha(46079), event: 'decision', action: 'wait', cls: 'no-receipt' },
    { at: isoH(2), pr: 46079, head: sha(46079), event: 'decision', action: 'hold', cls: 'held', why: 'hold by OP: smart-merge 의도 손실' },
    wob(-5, 46141, 'waits-on-base #46079 (op/elan-sim-pack-judge-butler)'),
    { at: isoH(111), pr: 45849, head: sha(45849), event: 'decision', action: 'hold', why: 'held: draft (GitHub)' },
    wob(-5, 46205, 'waits-on-base #45849 (op/smartsec-green-signer-server-identity)'),
    { at: isoH(3), pr: 47909, head: sha(47909), event: 'decision', action: 'wait', cls: 'no-receipt' },
    { at: isoH(90), pr: 47910, head: sha(47910), event: 'decision', action: 'wait', cls: 'waits-on-base', why: 'waits-on-base #47909 (op/b47909)' },
    wob(-4, 47911, 'waits-on-base #47910 (op/b47910)'),
    wob(-4, 47920, 'waits-on-base (op/gone-branch)'),
    { at: isoH(90), pr: 47929, head: sha(47929), event: 'decision', action: 'wait', cls: 'no-receipt' },
    wob(-3, 47930, 'waits-on-base #47929 (op/b47929)'),
  ];
  return { prs, ledger: L };
}

interface Gh { calls: string[]; prs: Pr[] }
type Meta = NonNullable<ReturnType<StackRebindPorts['baseMeta']>>;
/** The base PRs as GitHub has them (r1 m2: the lever reads them before any rebuild). */
const META: Record<number, Meta> = {
  47899: { state: 'MERGED', headRef: 'op/b47899', base: 'main', draft: false, title: '[OP] PR 47899', labels: [] },
  46115: { state: 'CLOSED', headRef: 'OP/booth-gen3d-text-1214', base: 'main', draft: false, title: '[OP] feat(booth-studio): generate 3D props', labels: [] },
  46519: { state: 'OPEN', headRef: 'OP/cred-restore-false-success', base: 'main', draft: false, title: '[OP] p0 CRED-RESTORE-FALSE-SUCCESS', labels: [] },
  46069: { state: 'OPEN', headRef: 'op/post-land-core-45642', base: 'main', draft: false, title: '[OP] POST-LAND-CORE-45642', labels: [] },
};
function universe(ctx: SimWorldScenarioContext, name: string, w: { prs: Pr[]; ledger: Record<string, unknown>[] },
  o: { limits?: { stallH: number; perPull: number } | null; dryMerge?: number[]; setBaseFail?: number[]; meta?: Record<number, Meta | null>; holds?: number[] | null } = {}) {
  const root = join(ctx.universeRoot, name); mkdirSync(join(root, 'land-graph'), { recursive: true });
  writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), w.ledger.map(r => JSON.stringify({ mode: 'live', ...r })).join('\n') + '\n');
  const ledger = () => readFileSync(join(root, 'land-graph', 'ledger.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  const gh: Gh = { calls: [], prs: w.prs.map(p => ({ ...p })) };
  const order: OrderPinPorts = { ledger, prs: () => gh.prs, pack: () => new Set(), runtimePins: (nowMs) => readRuntimePins(root, nowMs), putPin: (p, nowMs) => { putRuntimePin(root, p, nowMs); }, limits: () => ({ ttlMin: 120, activeMax: 4 }) };
  const stack: StackRebindPorts = {
    ledger, prs: () => gh.prs,
    limits: () => (o.limits === null ? null : o.limits ?? { stallH: 24, perPull: 4 }),
    rebuild: (m: StackMove, push: boolean) => {
      gh.calls.push(`rebuild #${m.pr} ${push ? 'push' : 'dry'} parent=${m.baseHead.slice(0, 8)}`);
      if ((o.dryMerge ?? []).includes(m.pr)) return { result: 'merged', newHead: sha(`${m.pr}e`) }; // no relevant parent → a plain main merge
      const newHead = sha(`${m.pr}f`);
      if (push) { const p = gh.prs.find(x => x.number === m.pr)!; p.head = newHead; }
      return { result: 'rebuilt', parents: [m.baseHead], newHead };
    },
    baseMeta: (n) => { gh.calls.push(`meta #${n}`); const m = o.meta && n in o.meta ? o.meta[n] : META[n]; return m ?? null; },
    holds: () => (o.holds === null ? null : new Set(o.holds ?? [])),
    handedOn: (nowMs, windowH) => liveStackRebindPorts(root).handedOn(nowMs, windowH), // the live reader of its own self-breach rows
    setBase: (n, base) => {
      gh.calls.push(`base #${n} → ${base}`);
      if ((o.setBaseFail ?? []).includes(n)) return { ok: false, why: 'GraphQL: was submitted too quickly' };
      gh.prs.find(x => x.number === n)!.base = base; return { ok: true };
    },
  };
  const levers: Record<string, SelfLever> = { ...trainSelfLevers(order, liveLandRepairPorts(root)), 'land-stack-rebind': landStackRebindLever(stack) };
  const tick = (min: number, v: number) => selfBreachTick({ stateRoot: root, actor: 'TRAIN-MANAGER', now: at(min), flow: lands(v), levers });
  const stacked = () => stackRebindPlan({ ledger: ledger(), prs: gh.prs, stallH: 24, max: 99 }, at(0).getTime());
  const verdict = (min: number, pr: number, cls: string, head?: string) => appendFileSync(join(root, 'land-graph', 'ledger.jsonl'),
    JSON.stringify({ mode: 'live', at: iso(min), pr, head: head ?? gh.prs.find(p => p.number === pr)!.head, event: 'decision', action: 'wait', cls, why: cls }) + '\n');
  return { root, gh, tick, stacked, verdict };
}

function replay(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const u = universe(ctx, 'replay', replayWorld(), { dryMerge: [46136] });
  const offMainBefore = u.gh.prs.filter(p => p.base !== 'main').length;
  const t = u.tick(0, 23);
  if (t.pulled[0]?.lever !== 'land-stack-rebind' || !t.failed.some(f => f.lever === 'land-order-pin') || !t.failed.some(f => f.lever === 'land-repair-lane'))
    return fail('REPLAY: order pin ⊕ repair lane have nothing → land-stack-rebind pulled', t);
  const calls = u.gh.calls.join(' | ');
  const want = ['meta #47899', 'rebuild #47900 dry parent=47899aaa', 'rebuild #47900 push parent=47899aaa', 'base #47900 → main',
    'meta #46115', 'rebuild #46440 dry parent=f7ebb9f6', 'rebuild #46440 push parent=f7ebb9f6', 'base #46440 → main',
    'meta #46069', 'rebuild #46136 dry parent=46069aaa',
    'meta #46519', 'rebuild #46521 dry parent=46519aaa', 'rebuild #46521 push parent=46519aaa', 'base #46521 → main'].join(' | ');
  if (calls !== want) return fail('REPLAY: merged → closed → stalled · dry before push · #46136 dry = plain merge → never pushed · no other PR touched', { calls, want });
  const why = t.pulled[0]!.why;
  for (const s of ['rebound 3', '#47900 op/b47899 → main', '#46440 OP/booth-gen3d-text-1214 → main', '#46521 OP/cred-restore-false-success → main', 'rebuild goal #46136 (stalled #46069 · dry merged)'])
    if (!why.includes(s)) return fail(`REPLAY: the ledger row names «${s}»`, why);
  const plan = u.stacked();
  const left = new Map(plan.left);
  const leftWant: Array<[number, RegExp]> = [[46122, /head is 7\.6 h old/], [46141, /base #46079 held/], [46205, /base #45849 draft/], [47911, /^chain: base #47910/], [47920, /base PR unknown/], [47930, /^draft$/]];
  for (const [n, re] of leftWant) if (!re.test(left.get(n) ?? '')) return fail(`REPLAY: #${n} left with its reason`, [...left]);
  const undo = JSON.parse(readFileSync(t.pulled[0]!.undo!, 'utf8')) as { snapshot?: { stacked?: Array<{ pr: number; base: string; head: string }> } };
  const u46521 = undo.snapshot?.stacked?.find(s => s.pr === 46521);
  if (undo.snapshot?.stacked?.length !== offMainBefore || u46521?.base !== 'OP/cred-restore-false-success' || u46521.head !== sha(46521)) return fail('REPLAY: undo = every stacked PR\'s old base ⊕ head', undo);
  const offMainAfter = u.gh.prs.filter(p => p.base !== 'main').length;
  if (offMainBefore - offMainAfter !== 3) return fail('REPLAY verify: 3 fewer stacked PRs (waits-on-base gone for the rebound)', { offMainBefore, offMainAfter });
  if (u.gh.prs.find(p => p.number === 46136)!.base !== 'op/post-land-core-45642' || u.gh.prs.find(p => p.number === 46136)!.head !== sha(46136)) return fail('REPLAY: #46136 untouched (head ⊕ base)', u.gh.prs);
  // r1 m4: the pull's own verify reads each rebound PR's next land verdict (the land graph re-decides them on their new heads)
  u.verdict(15, 47900, 'no-receipt'); u.verdict(16, 46440, 'no-receipt'); u.verdict(17, 46521, 'pregate-red');
  const v = u.tick(30, 31);
  const vv = v.verified.find(x => x.lever === 'land-stack-rebind');
  if (!vv?.ok || !/none waits on its base any more/.test(vv.why)) return fail('REPLAY: 23 → 31 ⊕ no rebound PR waits on its base = verified', v);
  // r1 should: #46136 (a rebuild goal) is handed on for stack_stall_h — the next candidates get the turn
  const handed = [...liveStackRebindPorts(u.root).handedOn(at(30).getTime(), 24)];
  if (handed.join(',') !== '46136') return fail('ROTATE: the rebuild goal #46136 is handed on (its own self-breach row)', handed);
  // r1 should (gates re-apply): the rebound head is judged by the shipped land decide like any new head — the old head's receipt never
  // lands it (stale-head) · no receipt = wait (the finisher's pregate runs first)
  const nb = u.gh.prs.find(p => p.number === 46521)! as unknown as PrInfo;
  const oldRc = { dir: '/r', head: sha(46521), host: 'h', focused: [], rawDir: '/r' } as Receipt;
  const d1 = decide({ pr: { ...nb, author: 'OP' }, receipt: oldRc, olderReceiptHead: sha(46521), focused: null, hold: null, security: [], landedBefore: false });
  const d2 = decide({ pr: { ...nb, author: 'OP' }, receipt: null, olderReceiptHead: null, focused: null, hold: null, security: [], landedBefore: false });
  if (nb.base !== 'main' || d1.action !== 'refuse' || d1.cls !== 'stale-head' || d2.action !== 'wait' || d2.cls !== 'no-receipt') return fail('GATES: the rebound head needs its own receipt (old head\'s = stale-head · none = no-receipt)', { d1, d2 });
  const w2 = replayWorld();
  const p2 = stackRebindPlan({ ledger: w2.ledger as never, prs: w2.prs, stallH: 24, max: 9, handedOn: new Set(handed) }, at(30).getTime());
  if (p2.moves.some(m => m.pr === 46136) || !/rebuild goal within 24 h — handed on/.test(new Map(p2.left).get(46136) ?? '') || p2.moves.map(m => m.pr).join(',') !== '47900,46440,46521')
    return fail('ROTATE: a handed-on child is out of the plan — the next candidates get the turn', p2);
  return null;
}

function verifyMiss(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const u = universe(ctx, 'verify-miss', replayWorld(), { dryMerge: [46136] });
  u.tick(0, 23);
  u.verdict(15, 47900, 'no-receipt', sha(47900)); u.verdict(16, 46521, 'waits-on-base'); // #47900: a late verdict on its OLD head only · #46440 none
  const v = u.tick(30, 31).verified.find(x => x.lever === 'land-stack-rebind');
  if (v?.ok !== false || !/#47900 no verdict on 47900faaaaaa yet/.test(v.why) || !/#46440 no verdict on 46440faaaaaa yet/.test(v.why) || !/#46521 still waits-on-base/.test(v.why))
    return fail('VERIFY: lands met but a rebound PR still waits on its base / has no verdict on its REBUILT head (an old head\'s late verdict never counts) = unverified', v);
  return null;
}

function ledgerHold(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  // r1b m2: the land ledger's word on the base wins too — a land hold (holds.json) · a merged / closed base whose last verdict is a
  // hold / security finding → left · holds unreadable → the lever fails closed
  const w = replayWorld();
  w.ledger.push({ at: isoH(60), pr: 46115, head: 'f7ebb9f6d7224c1cf16d2b029984bd0122a08504', event: 'refused', cls: 'security-finding', why: 'security-4 FAIL' });
  const u = universe(ctx, 'ledger-hold', w, { holds: [46519], dryMerge: [46136] });
  const p = stackRebindPlan({ ledger: w.ledger as never, prs: w.prs, stallH: 24, max: 9, holds: new Set([46519]) }, at(0).getTime());
  const left = new Map(p.left);
  if (!/base #46519 under a land hold/.test(left.get(46521) ?? '') || !/closed base #46115 last verdict security-finding/.test(left.get(46440) ?? '')) return fail('LEDGER-HOLD: land hold ⊕ security-finding base left', p);
  u.tick(0, 23);
  if (u.gh.calls.some(c => /#46521|#46440/.test(c))) return fail('LEDGER-HOLD: neither child touched', u.gh.calls);
  const n = universe(ctx, 'holds-unreadable', replayWorld(), { holds: null });
  const t = n.tick(0, 23);
  if (n.gh.calls.length || !t.failed.some(f => f.lever === 'land-stack-rebind' && /land holds unreadable/.test(f.why))) return fail('LEDGER-HOLD: holds unreadable → fail closed', t);
  return null;
}

function baseCheck(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  // r1 m2: the merged / closed / stalled base as GitHub has it must match — a closed chain · a held merged base · another head branch · unreadable
  const u = universe(ctx, 'base-check', replayWorld(), { meta: {
    47899: { ...META[47899]!, labels: ['hold'] },
    46115: { ...META[46115]!, base: 'OP/booth-gen3d-1213' },
    46519: { ...META[46519]!, headRef: 'OP/another-branch' },
    46069: null,
  } });
  const t = u.tick(0, 23);
  const f = t.failed.find(x => x.lever === 'land-stack-rebind');
  if (u.gh.calls.some(c => !c.startsWith('meta ')) || !f) return fail('BASE-CHECK: no rebuild · no base edit when the base PR does not match', { calls: u.gh.calls, t });
  for (const s of ['#47900 (base #47899 hold label)', '#46440 (base #46115 chain (its base OP/booth-gen3d-1213))', '#46521 (base #46519 head branch OP/another-branch ≠ OP/cred-restore-false-success)', '#46136 (base #46069 unreadable)'])
    if (!f.why.includes(s)) return fail(`BASE-CHECK: «${s}»`, f.why);
  return null;
}

// ── r1 m1·m3: the push guard on a REAL git world (bare origin · refs/pull/<n>/head) through the real smart-merge ──────────────────
const GENV = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
function g(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', timeout: 30_000, env: GENV });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${(r.stderr ?? '').slice(0, 200)}`);
  return (r.stdout ?? '').trim();
}
function gitWorld(root: string, shared = false) {
  mkdirSync(root, { recursive: true });
  g(root, 'init', '-q', '--bare', '-b', 'main', 'origin.git');
  const w = join(root, 'w'); g(root, 'clone', '-q', join(root, 'origin.git'), 'w');
  g(w, 'config', 'user.email', 'sim@example.invalid'); g(w, 'config', 'user.name', 'sim');
  const commit = (file: string, text: string, msg: string) => { writeFileSync(join(w, file), text); g(w, 'add', file); g(w, 'commit', '-q', '-m', msg); return g(w, 'rev-parse', 'HEAD'); };
  g(w, 'checkout', '-q', '-b', 'main'); commit('a.txt', 'a\n', 'main a'); if (shared) commit('s.txt', '1\n2\n3\n4\n5\n', 'main s'); g(w, 'push', '-q', 'origin', 'main');
  // shared = base and child edit ONE file (s.txt line 1 · line 5) — the base change lives inside a file the child also touches
  g(w, 'checkout', '-q', '-b', 'op/base'); const baseHead = shared ? commit('s.txt', 'B\n2\n3\n4\n5\n', 'base change') : commit('b.txt', 'base\n', 'base change'); g(w, 'push', '-q', 'origin', 'op/base', 'op/base:refs/pull/1/head');
  g(w, 'checkout', '-q', '-b', 'op/child'); const childHead = shared ? commit('s.txt', 'B\n2\n3\n4\nC\n', 'child change') : commit('c.txt', 'child\n', 'child change'); g(w, 'push', '-q', 'origin', 'op/child', 'op/child:refs/pull/2/head');
  g(w, 'checkout', '-q', 'main'); commit('m.txt', 'main moved\n', 'main moves'); g(w, 'push', '-q', 'origin', 'main');
  const repo = join(root, 'land'); g(root, 'clone', '-q', join(root, 'origin.git'), 'land');
  const remoteChild = () => g(join(root, 'origin.git'), 'rev-parse', 'refs/heads/op/child');
  const fileAt = (sha: string, f: string) => g(join(root, 'origin.git'), 'show', `${sha}:${f}`);
  const filesAt = (sha: string) => g(join(root, 'origin.git'), 'ls-tree', '--name-only', sha).split('\n').sort().join(',');
  return { w, repo, baseHead, childHead, remoteChild, filesAt, fileAt, commit };
}
function gitGuard(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const run = (name: string, o: { parentHeads: string[]; shared?: boolean; withBase?: boolean }) => {
    const x = gitWorld(join(ctx.universeRoot, name), o.shared);
    const m = { basePr: 1, baseHead: x.baseHead };
    const guard = stackPushGuard(m);
    const r = refreshSync({ repo: x.repo, pr: 2, head: x.childHead, branch: 'op/child', parentHeads: o.withBase ? [x.baseHead] : o.parentHeads, lockDir: join(ctx.universeRoot, name, 'locks'), handBusyCheck: () => null, caller: 'sim-stack-rebind',
      beforePush: guard });
    return { x, r };
  };
  // CLEAN: the own commit rebuilt onto main (parent = the base head) → pushed (a fast-forward) · b.txt (the base's) not in it
  const c = run('git-carried', { parentHeads: [] });
  const clean = (() => { const x = gitWorld(join(ctx.universeRoot, 'git-ok')); const guard = stackPushGuard({ basePr: 1, baseHead: x.baseHead });
    const r = refreshSync({ repo: x.repo, pr: 2, head: x.childHead, branch: 'op/child', parentHeads: [x.baseHead], lockDir: join(ctx.universeRoot, 'git-ok', 'locks'), handBusyCheck: () => null, caller: 'sim-stack-rebind', beforePush: guard });
    return { x, r }; })();
  if (clean.r.result !== 'rebuilt' || clean.x.remoteChild() !== clean.r.newHead || clean.x.filesAt(clean.r.newHead) !== 'a.txt,c.txt,m.txt'
    || g(clean.x.repo, 'merge-base', '--is-ancestor', clean.x.childHead, clean.r.newHead) !== '')
    return fail('GIT CLEAN: own commit c.txt onto main (a.txt m.txt) · pushed as a fast-forward · the base\'s b.txt not carried', { r: clean.r });
  // CARRIED: no relevant parent → a plain main merge would carry b.txt → the guard refuses before the push · origin untouched
  if (c.r.result !== 'error' || !/not an own-commit rebuild/.test('why' in c.r ? c.r.why : '') || c.x.remoteChild() !== c.x.childHead)
    return fail('GIT CARRIED: a merge that carries the base change is refused · nothing pushed', c.r);
  // r1b m1 SAME FILE: the base change sits in a file the child also edits — a plain main merge is refused (file sets cannot see it) ·
  // the rebuild keeps only the child's line (line 5 → C) on main's file (line 1 stays 1 — the base's B is not carried)
  const sf = run('git-same-file-merge', { parentHeads: [], shared: true });
  if (sf.r.result !== 'error' || !/not an own-commit rebuild/.test('why' in sf.r ? sf.r.why : '') || sf.x.remoteChild() !== sf.x.childHead)
    return fail('GIT SAME-FILE: a plain merge carrying the base edit inside a shared file is refused · nothing pushed', sf.r);
  const sr = run('git-same-file-rebuild', { parentHeads: [], shared: true, withBase: true });
  if (sr.r.result !== 'rebuilt' || sr.x.remoteChild() !== sr.r.newHead || sr.x.fileAt(sr.r.newHead, 's.txt') !== '1\n2\n3\n4\nC')
    return fail('GIT SAME-FILE: the rebuild carries the child\'s line only (s.txt = 1 2 3 4 C)', { r: sr.r, s: sr.r.result === 'rebuilt' ? sr.x.fileAt(sr.r.newHead, 's.txt') : null });
  // MOVED: the base PR head moves while the rebuild runs → refused right before the push · origin untouched
  const mv = (() => { const x = gitWorld(join(ctx.universeRoot, 'git-moved')); const guard = stackPushGuard({ basePr: 1, baseHead: x.baseHead });
    const r = refreshSync({ repo: x.repo, pr: 2, head: x.childHead, branch: 'op/child', parentHeads: [x.baseHead], lockDir: join(ctx.universeRoot, 'git-moved', 'locks'), handBusyCheck: () => null, caller: 'sim-stack-rebind',
      beforePush: (w, wt, io) => { g(x.w, 'checkout', '-q', 'op/base'); x.commit('b2.txt', 'later\n', 'base moves'); g(x.w, 'push', '-q', '-f', 'origin', 'op/base:refs/pull/1/head'); return guard(w, wt, io); } });
    return { x, r }; })();
  if (mv.r.result !== 'error' || !/base #1 moved to/.test('why' in mv.r ? mv.r.why : '') || mv.x.remoteChild() !== mv.x.childHead)
    return fail('GIT MOVED: a base head that moved during the rebuild is refused · nothing pushed', mv.r);
  // r1c MAIN MOVES between the dry run and the live one (the lever's two calls): the live rebuild + guard re-read the NEW main —
  // an unrelated main commit → the own commit lands on the new main (pushed · a fast-forward · base file not carried); a main commit
  // that clashes with the own change → the live rebuild stops (conflict) → nothing pushed, origin untouched
  for (const clash of [false, true]) {
    const name = clash ? 'git-main-moves-clash' : 'git-main-moves';
    const x = gitWorld(join(ctx.universeRoot, name)); const guard = stackPushGuard({ basePr: 1, baseHead: x.baseHead });
    const call = (push: boolean) => refreshSync({ repo: x.repo, pr: 2, head: x.childHead, branch: 'op/child', parentHeads: [x.baseHead], push, lockDir: join(ctx.universeRoot, name, 'locks'), handBusyCheck: () => null, caller: 'sim-stack-rebind', beforePush: guard });
    const dry = call(false);
    if (dry.result !== 'rebuilt' || x.remoteChild() !== x.childHead) return fail(`GIT MAIN-MOVES${clash ? ' clash' : ''}: the dry run rebuilds and pushes nothing`, dry);
    g(x.w, 'checkout', '-q', 'main'); const main2 = clash ? x.commit('c.txt', 'main wrote it first\n', 'main clashes') : x.commit('m2.txt', 'm2\n', 'main moves again'); g(x.w, 'push', '-q', 'origin', 'main');
    const live = call(true);
    if (!clash) {
      if (live.result !== 'rebuilt' || x.remoteChild() !== live.newHead || dry.result === 'rebuilt' && live.newHead === dry.newHead
        || x.filesAt(live.newHead) !== 'a.txt,c.txt,m.txt,m2.txt' || g(join(ctx.universeRoot, name, 'origin.git'), 'merge-base', '--is-ancestor', main2, live.newHead) !== '')
        return fail('GIT MAIN-MOVES: the live rebuild lands on the NEW main (m2.txt) · pushed · base b.txt not carried', { dry, live });
    } else if (live.result === 'rebuilt' || live.result === 'merged' || x.remoteChild() !== x.childHead) {
      return fail('GIT MAIN-MOVES clash: the live rebuild stops · nothing pushed · origin untouched', { dry, live });
    }
  }
  return null;
}

function cap(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const u = universe(ctx, 'cap', replayWorld(), { limits: { stallH: 24, perPull: 1 } });
  const t = u.tick(0, 23);
  if (t.pulled[0]?.lever !== 'land-stack-rebind' || u.gh.calls.join(' | ') !== 'meta #47899 | rebuild #47900 dry parent=47899aaa | rebuild #47900 push parent=47899aaa | base #47900 → main')
    return fail('CAP: per pull 1 → only the merged-base child', { t, calls: u.gh.calls });
  // a longer stall bar: 70 h → #46521 (63 h) is not stalled any more · #46136 (94 h) still is
  const p = stackRebindPlan({ ledger: replayWorld().ledger as never, prs: replayWorld().prs, stallH: 70, max: 9 }, at(0).getTime());
  if (p.moves.map(m => `${m.pr}:${m.kind}`).join(',') !== '47900:merged,46440:closed,46136:stalled') return fail('CAP: stack_stall_h is the bar', p.moves);
  return null;
}

function stuck(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const u = universe(ctx, 'stuck', replayWorld(), { setBaseFail: [47900, 46440, 46521], dryMerge: [46136] });
  const t = u.tick(0, 23);
  const f = t.failed.find(x => x.lever === 'land-stack-rebind');
  if (!f || !/STUCK #47900 rebuilt .* but base still op\/b47899 .* gh pr edit 47900 --base main/.test(f.why)) return fail('STUCK: a refused base edit is named with the hand command · nothing rebound = failed', t);
  if (u.gh.prs.filter(p => p.base !== 'main').length !== replayWorld().prs.filter(p => p.base !== 'main').length) return fail('STUCK: no base changed', u.gh.prs);
  return null;
}

function unreadable(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const u = universe(ctx, 'unreadable', replayWorld(), { limits: null });
  const t = u.tick(0, 23);
  const rows = readRx(rxPath(u.root, 'organ', { organ: 'tc' }, loadElanLedgerPolicy()));
  if (u.gh.calls.length || !t.escalated || !/land-stack-rebind: train-manager agent\.yaml stack_stall_h \/ stack_rebind_per_pull unreadable/.test(t.escalated.why) || rows.length !== 1 || rows[0]!.actor !== 'TC')
    return fail('UNREADABLE: limits unreadable → no rebuild · the three reasons climb in one Rx row to TC', { t, calls: u.gh.calls, rows });
  return null;
}

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  for (const s of [replay, verifyMiss, ledgerHold, baseCheck, gitGuard, cap, stuck, unreadable]) { const r = s(ctx); if (r) return r; }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'TRAIN-MANAGER-STACK-REBIND-LEVER', title: '스택 재결속 지렛대 — waits-on-base 정지 PR: 기반 병합·닫힘·정체 → 고유 커밋만 main 위로(dry 먼저 · force 0) · 사슬·보류·판별 불가는 그대로 · 12-17 실측 재생', run: scene },
];
