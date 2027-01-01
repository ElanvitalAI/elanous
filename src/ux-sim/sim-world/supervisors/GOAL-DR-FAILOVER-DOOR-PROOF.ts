// DR-FAILOVER-DOOR — the scene (#46836 @32a17073c7). Synthetic events through the REAL entry point (src/hq/dr-failover-door.ts ·
// drFailoverDoorMain: status · start · request · tick · cancel) over a fake control host (lease file · tailscale · curl · gcloud ·
// the DR card command · the DR telegram), one universe home per world, a fixed clock (12-16 05:40 KST — the dream 실측 time).
// C1: `start --apply` without DR_FAILOVER_CONFIRM=TRANSFER → rc 3 before anything is read (but the door policy), run or written.
// C2: the door opens only on ladder DOWN (renewal stopped ∧ nexus not 200 ∧ no ping) ∧ no hold ∧ VM stopped — else STOP lines + rc 3.
// C3: apply = one B_CLOUD decision (fence = lease holder ⊕ generation · admitted by the VM entry) ⊕ one start-only VM start ⊕ door/DR
//     ledgers ⊕ one DR telegram line · a fresh decision is reused · the crown card: YES → tick applies · NO → declined · silence →
//     expired · cancel → NONE decision newest.
// E1: the pinned dream shape — lease renewing · nexus ✗ · ping ✓ → CLOSED · tokenless apply rc 3 · decision count unchanged.
// The disabling mutation (`mutation = true`) runs the same events against a ladder policy whose renewal-stopped rule is disabled
// (renew_stale_sec 1 ⇒ every lease counts as stale): the scene must come out RED.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { drFailoverDoorMain, type DoorPorts } from '../../../hq/dr-failover-door.js';
import { admitDrDecision } from '../../../hq/dr-failover.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = Date.parse('2026-12-16T05:40:00+09:00') / 1000;
const TOKEN = { DR_FAILOVER_CONFIRM: 'TRANSFER' };

interface Spec {
  renewAgo: number; nexus200?: boolean; ping?: boolean; pongOnTry?: number; vm?: string; hold?: boolean; gen?: number | null;
  startRc?: number; cardOk?: boolean; env?: Record<string, string>;
}
interface World {
  home: string; cfg: string; clock: { t: number }; spec: Spec; runs: { argv: string[]; env?: Record<string, string> }[]; sent: string[];
  lines: string[]; reads: string[]; ports: DoorPorts; extra: string[];
}

function writeLease(w: World): void {
  writeFileSync(join(w.home, '.elanous-hq', 'lease.json'), JSON.stringify({ holder: 'office-hq', ...(w.spec.gen === null ? {} : { generation: w.spec.gen ?? 16 }), renewedAt: w.clock.t - w.spec.renewAgo }));
}

function world(root: string, spec: Spec, mutation: boolean): World {
  const home = mkdtempSync(join(root, 'door-home-'));
  const cfg = join(home, 'cfg');
  mkdirSync(join(home, '.elanous-hq'), { recursive: true });
  mkdirSync(cfg, { recursive: true });
  writeFileSync(join(cfg, 'config.json'), JSON.stringify({ hq: { hostName: 'control-1', standby: 'standby-1' } }));
  const extra: string[] = [];
  if (mutation) {
    // The disabling mutation: the renewal-stopped rule of the ladder policy is switched off (every renewal age counts as stale).
    const mutated = join(home, 'ladder-mutated.yaml');
    const src = readFileSync(join(import.meta.dir, '../../../../graphs/policies/hq-dr-ladder.yaml'), 'utf8');
    writeFileSync(mutated, src.replace(/renew_stale_sec: \d+/, 'renew_stale_sec: 1'));
    extra.push('--policy', mutated);
  }
  const w = { home, cfg, clock: { t: T0 }, spec, runs: [], sent: [], lines: [], reads: [], extra } as unknown as World;
  w.ports = {
    now: () => w.clock.t, home, env: spec.env ?? {},
    readText: (path) => { w.reads.push(path); return readFileSync(path, 'utf8'); },
    send: async (text) => { w.sent.push(text); return { sent: true }; },
    run: (cmd, args, env) => {
      w.runs.push({ argv: [cmd, ...args], env });
      const s = w.spec;
      if (cmd === 'tailscale' && args[0] === 'status') return { status: 0, stdout: JSON.stringify({ BackendState: 'Running', MagicDNSSuffix: 'tn.example' }), stderr: '' };
      if (cmd === 'tailscale' && args[0] === 'ping') {
        const n = w.runs.filter((r) => r.argv[0] === 'tailscale' && r.argv[1] === 'ping').length;
        return s.ping || n === s.pongOnTry ? { status: 0, stdout: 'pong from x', stderr: '' } : { status: 1, stdout: '', stderr: 'ping "x" timed out' };
      }
      if (cmd === 'curl') return s.nexus200 ? { status: 0, stdout: '200', stderr: '' } : { status: 28, stdout: '000', stderr: '' };
      if (cmd === 'gcloud' && args[2] === 'describe') return { status: 0, stdout: `${s.vm ?? 'TERMINATED'}\n`, stderr: '' };
      if (cmd === 'gcloud' && args[2] === 'start') return { status: s.startRc ?? 0, stdout: '', stderr: s.startRc ? 'quota exceeded' : '' };
      if (cmd === 'python3') return { status: 0, stdout: JSON.stringify({ ok: s.cardOk !== false, messageId: 7 }), stderr: '' };
      return { status: 1, stdout: '', stderr: 'unexpected' };
    },
  };
  writeLease(w);
  if (spec.hold) { mkdirSync(join(home, '.elanous-hq', 'dr'), { recursive: true }); writeFileSync(join(home, '.elanous-hq', 'dr', 'hold'), 'hold\n'); }
  return w;
}

const dr = (w: World, ...p: string[]) => join(w.home, '.elanous-hq', 'dr', ...p);
const door = (w: World, ...argv: string[]) => { w.lines = []; return drFailoverDoorMain([...argv, '--config-dir', w.cfg, ...w.extra], w.ports, (l) => w.lines.push(l)); };
const starts = (w: World) => w.runs.filter((r) => r.argv[0] === 'gcloud' && r.argv[3] === 'start');
const cards = (w: World) => w.runs.filter((r) => r.argv[0] === 'python3');
const decisionFiles = (w: World) => (existsSync(dr(w, 'decisions')) ? readdirSync(dr(w, 'decisions')).filter((f) => f.endsWith('.json')).sort() : []);
const decision = (w: World, f: string) => JSON.parse(readFileSync(dr(w, 'decisions', f), 'utf8')) as Record<string, any>;
const newest = (w: World) => decisionFiles(w).at(-1);
const rows = (w: World, file: string): Record<string, any>[] =>
  existsSync(dr(w, file)) ? readFileSync(dr(w, file), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, any>) : [];
const actions = (w: World) => rows(w, 'failover-door.jsonl').map((r) => String(r.action));
const stops = (w: World) => w.lines.map((l) => /^ {2}STOP (\S+)/.exec(l)?.[1]).filter((x): x is string => !!x);
const request = (w: World) => JSON.parse(readFileSync(dr(w, 'failover-request.json'), 'utf8')) as Record<string, any>;
const archived = (w: World, id: string, outcome: string) => existsSync(dr(w, `failover-request.${id}.${outcome}.json`));
const answer = (w: World, id: string, at: string, a: 'yes' | 'no') =>
  writeFileSync(dr(w, 'crown-answers.jsonl'), `${JSON.stringify({ at, event: 'crown-answer', id, answer: a, sim: false })}\n`, { flag: 'a' });
const seedNone = (w: World) => {
  mkdirSync(dr(w, 'decisions'), { recursive: true });
  writeFileSync(dr(w, 'decisions', 'DEC-20261215-000000.json'), JSON.stringify({ decision_id: 'DEC-20261215-000000', source: 'live', universe: 'ops', scenario: 'NONE', target: 'hq-cloud',
    approval: { required: false, by: 'OP', card_id: 'cli:control-1', state: 'no' }, dry_run: true, decided_kst: '2026-12-15 00:00:00 KST', fence: null }));
};

/** C1 — a tokenless apply: rc 3 before anything is read, run, written or sent. */
async function tokenless(root: string, mutation: boolean) {
  const w = world(root, { renewAgo: 3600 }, mutation);
  const none = await door(w, 'start', '--apply', '--reason', 'x');
  const afterNone = { reads: w.reads.map((r) => basename(r)), runs: w.runs.length, sent: w.sent.length, stateDir: existsSync(dr(w)), refused: w.lines.some((l) => l.includes('apply refused: DR_FAILOVER_CONFIRM=TRANSFER is required')) };
  w.ports.env = { DR_FAILOVER_CONFIRM: 'transfer' };
  const wrong = await door(w, 'start', '--apply');
  const afterWrong = { reads: w.reads.map((r) => basename(r)), runs: w.runs.length, sent: w.sent.length, stateDir: existsSync(dr(w)), refused: w.lines.some((l) => l.includes('apply refused: DR_FAILOVER_CONFIRM=TRANSFER is required')) };
  const dry = await door(w, 'start');
  return { none, afterNone, wrong, afterWrong,
    dry: [dry, w.lines.some((l) => l.includes('PLAN write decision')), starts(w).length, decisionFiles(w).length, actions(w), w.sent[0]?.includes('no VM start requested')] };
}

/** C2 — the guards, one case per world: [rc, VM starts, decision files, STOP guard ids]. */
async function matrix(root: string, mutation: boolean) {
  const out: Record<string, unknown> = {};
  const cases: [string, Spec][] = [
    ['dead', { renewAgo: 3600 }],
    ['unreadable', { renewAgo: 3600 }],
    ['renewing', { renewAgo: 30 }],
    ['nexus200', { renewAgo: 3600, nexus200: true }],
    ['ping', { renewAgo: 3600, ping: true }],
    ['lostPacket', { renewAgo: 3600, pongOnTry: 3 }],
    ['hold', { renewAgo: 3600, hold: true }],
    ['vmRunning', { renewAgo: 3600, vm: 'RUNNING' }],
    ['noGeneration', { renewAgo: 3600, gen: null }],
  ];
  for (const [name, spec] of cases) {
    const w = world(root, { ...spec, env: TOKEN }, mutation);
    if (name === 'unreadable') {
      mkdirSync(dr(w, 'decisions'), { recursive: true });
      writeFileSync(dr(w, 'decisions', 'broken.json'), '{');
    }
    out[name] = [await door(w, 'start', '--apply'), starts(w).length, decisionFiles(w).length, stops(w)];
  }
  return out;
}

/** E1 — the dream 12-16 05:40 shape: the HQ renews its lease, nexus ✗, ping ✓ → CLOSED (pinned). */
async function pinned(root: string, mutation: boolean) {
  const w = world(root, { renewAgo: 30, ping: true }, mutation);
  seedNone(w);
  const before = decisionFiles(w).length;
  const status = await door(w, 'status');
  const closedLine = w.lines.some((l) => l.startsWith('door: CLOSED'));
  const dry = await door(w, 'start');
  const tokenless = await door(w, 'start', '--apply');
  w.ports.env = TOKEN;
  const typed = await door(w, 'start', '--apply');
  const request3 = await door(w, 'request', '--reason', 'x');
  return { status, closedLine, dry, tokenless, typed, request3, before, after: decisionFiles(w).length, starts: starts(w).length, cards: cards(w).length };
}

/** C3 — apply: decision ⊕ VM start ⊕ ledgers ⊕ telegram · fencing · reuse · start failure. */
async function applyFlow(root: string, mutation: boolean) {
  const w = world(root, { renewAgo: 3600, env: TOKEN }, mutation);
  const first = await door(w, 'start', '--apply', '--reason', 'office power loss');
  const files = decisionFiles(w);
  const d = decision(w, files[0]!);
  const startRun = starts(w)[0];
  const admitted = admitDrDecision({ ...d, fence: d.fence ?? undefined } as never, { self: 'hq-cloud', nowMs: T0 * 1000 + 60_000, apply: true });
  const one = {
    rc: first, files: files.length, decisionId: d.decision_id,
    d: [d.scenario, d.universe, d.source, d.approval.state, d.approval.by, d.approval.card_id, d.dry_run, d.target, d.fence.demote, d.fence.lease_generation],
    admitted, start: startRun?.argv, gcloudDir: startRun?.env?.CLOUDSDK_CONFIG?.slice(w.home.length + 1),
    ledger: rows(w, 'failover-door.jsonl').map((r) => [r.action, r.reused, r.by, r.fence.generation]),
    drLedger: rows(w, 'ledger.jsonl').map((r) => [r.runner, r.source, r.action]),
    telegram: [w.sent.length, w.sent[0]?.startsWith('▶️ Cloud HQ move started · DEC-20261216-054000')],
  };
  // a fresh decision for the same lease is reused (the door only starts the VM again)
  w.clock.t = T0 + 300;
  const reuse = [await door(w, 'start', '--apply'), decisionFiles(w).length, starts(w).length, rows(w, 'failover-door.jsonl').at(-1)?.reused];
  // the lease generation moved: the old fence is never reused — a new decision fenced by generation 17
  w.spec.gen = 17; writeLease(w); w.clock.t = T0 + 360;
  const moved = [await door(w, 'start', '--apply'), decisionFiles(w).length, decision(w, newest(w)!).fence.lease_generation, rows(w, 'failover-door.jsonl').at(-1)?.reused];
  // older than the VM's freshness window: a new decision again
  w.clock.t = T0 + 360 + 40 * 60;
  const stale = [await door(w, 'start', '--apply'), decisionFiles(w).length, rows(w, 'failover-door.jsonl').at(-1)?.reused, starts(w).length];
  // a VM start that fails: rc 1 · recorded · the crown is told
  const f = world(root, { renewAgo: 3600, env: TOKEN, startRc: 1 }, mutation);
  const failed = [await door(f, 'start', '--apply'), decisionFiles(f).length, actions(f), f.sent[0]?.startsWith('🚨 Cloud HQ move: decision DEC-20261216-054000 written but hq-cloud did not start')];
  return { one, reuse, moved, stale, failed };
}

/** C3 — the crown card: request → YES/NO/expiry/cancel, with the same apply behind the tick. */
async function cardFlow(root: string, mutation: boolean) {
  // closed door → no card
  const living = world(root, { renewAgo: 30, ping: true }, mutation);
  const closed = [await door(living, 'request', '--reason', 'x'), cards(living).length, existsSync(dr(living, 'failover-request.json'))];

  // YES
  const y = world(root, { renewAgo: 3600 }, mutation);
  const sent = await door(y, 'request', '--reason', 'office dark');
  const req = request(y);
  const card = cards(y)[0]!.argv;
  const requested = {
    sent, cards: cards(y).length, cardArgs: [basename(card[1]!), card[2], card[3] === '--id' && card[4] === req.id],
    idShape: /^FOV-20261216-054000-[0-9a-f]{6}$/.test(req.id), body: [req.holder, req.generation, req.target, req.expiresAt - T0, req.reason],
    text: [String(card[6]).includes('YES = start hq-cloud + B_CLOUD decision (fence office-hq gen 16)'), String(card[6]).includes('no answer in 30 min = expires')],
    again: await door(y, 'request', '--reason', 'again'), cardsAfterAgain: cards(y).length,
    ledger: actions(y),
  };
  const silent = [await door(y, 'tick'), starts(y).length, existsSync(dr(y, 'failover-request.json'))];
  y.clock.t = T0 + 120;
  answer(y, req.id, '2026-12-16 05:41:00 KST', 'yes');
  const yes = [await door(y, 'tick'), starts(y).length, decisionFiles(y).length, decision(y, newest(y)!).approval.card_id === `tg-dr:${req.id}`, archived(y, req.id, 'applied'),
    existsSync(dr(y, 'failover-request.json')), actions(y).at(-1), y.sent.at(-1)?.startsWith('▶️ Cloud HQ move started')];
  const twice = [await door(y, 'tick'), starts(y).length];

  // NO
  const n = world(root, { renewAgo: 3600 }, mutation);
  await door(n, 'request', '--reason', 'x');
  const nReq = request(n);
  answer(n, nReq.id, '2026-12-16 05:40:00 KST', 'no');
  const no = [await door(n, 'tick'), starts(n).length, decisionFiles(n).length, archived(n, nReq.id, 'declined'), actions(n).at(-1), n.sent.at(-1)?.includes('declined (NO)')];

  // silence → expiry · a YES stamped after the expiry is no answer
  const e = world(root, { renewAgo: 3600 }, mutation);
  await door(e, 'request', '--reason', 'x');
  const eReq = request(e);
  e.clock.t = T0 + 1800;
  const quiet = [await door(e, 'tick'), starts(e).length, archived(e, eReq.id, 'expired'), actions(e).at(-1), e.sent.at(-1)?.includes('expired')];
  const late = world(root, { renewAgo: 3600 }, mutation);
  await door(late, 'request', '--reason', 'x');
  const lReq = request(late);
  answer(late, lReq.id, '2026-12-16 06:11:00 KST', 'yes');
  late.clock.t = T0 + 1920;
  const lateYes = [await door(late, 'tick'), starts(late).length, archived(late, lReq.id, 'expired'), decisionFiles(late).length];

  // the lease moved between the card and the YES → a new card is needed (card-matches)
  const m = world(root, { renewAgo: 3600 }, mutation);
  await door(m, 'request', '--reason', 'x');
  const mReq = request(m);
  m.spec.gen = 17; writeLease(m); m.clock.t = T0 + 60;
  answer(m, mReq.id, '2026-12-16 05:40:30 KST', 'yes');
  const moved = [await door(m, 'tick'), starts(m).length, decisionFiles(m).length, archived(m, mReq.id, 'refused'), actions(m).at(-1), rows(m, 'failover-door.jsonl').at(-1)?.stops, m.sent.at(-1)?.startsWith('⛔ Cloud move NOT started')];

  // cancel: a NONE decision becomes the newest · the pending card closes · no VM call
  const c = world(root, { renewAgo: 3600 }, mutation);
  await door(c, 'request', '--reason', 'x');
  const cReq = request(c);
  const cancel = [await door(c, 'cancel', '--reason', 'office back'), starts(c).length, decisionFiles(c).length];
  const none = decision(c, newest(c)!);
  const cancelled = { cancel, none: [none.scenario, none.approval.state, none.dry_run, none.fence], closed: [archived(c, cReq.id, 'cancelled'), existsSync(dr(c, 'failover-request.json'))],
    ledger: actions(c).at(-1), told: c.sent.at(-1)?.startsWith('⏹️ Cloud move stand-down'), noReason: await door(c, 'cancel'), tick: [await door(c, 'tick'), starts(c).length] };

  // the card door fails: no silent pending request
  const bad = world(root, { renewAgo: 3600, cardOk: false }, mutation);
  const failed = [await door(bad, 'request', '--reason', 'x'), existsSync(dr(bad, 'failover-request.json')), actions(bad)];
  // COREFIX-51918: two unreadable requests in one second whose random parts are the same · and one that a new request finds in its way.
  const k = world(root, { renewAgo: 3600 }, mutation), path = dr(k, 'failover-request.json');
  let drawn = 0;
  k.ports.suffix = () => ['aaaaaa', 'aaaaaa', 'bbbbbb', 'aaaaaa', 'cccccc'][drawn++] ?? 'dddddd';
  mkdirSync(dr(k), { recursive: true });
  const first = '{"id":"FOV-OLD","expiresAt":99999999999}', kept = () => readdirSync(dr(k)).filter((f) => f.includes('.unreadable-')).map((f) => readFileSync(dr(k, f), 'utf8')).sort();
  writeFileSync(path, '{torn-1'); const one = await door(k, 'tick');
  writeFileSync(path, '{torn-2'); const two = await door(k, 'tick');
  writeFileSync(path, first); const asked = await door(k, 'request', '--reason', 'x');
  const evidence = { ticks: [one, two], asked, kept: kept(), names: drawn, fresh: request(k).id !== 'FOV-OLD', ledger: actions(k) };
  // no free name at all: the old file stays where it is, and no card goes out
  const full = world(root, { renewAgo: 3600 }, mutation);
  full.ports.suffix = () => 'aaaaaa';
  mkdirSync(dr(full), { recursive: true });
  writeFileSync(dr(full, 'failover-request.json'), '{torn-3'); await door(full, 'tick');
  writeFileSync(dr(full, 'failover-request.json'), first);
  const noName = [await door(full, 'request', '--reason', 'x'), cards(full).length, readFileSync(dr(full, 'failover-request.json'), 'utf8') === first];
  return { closed, requested, silent, yes, twice, no, quiet, lateYes, moved, cancelled, failed, evidence, noName };
}

export async function doorProof(root: string, mutation = false) {
  const seen = { tokenless: await tokenless(root, mutation), matrix: await matrix(root, mutation), pinned: await pinned(root, mutation), apply: await applyFlow(root, mutation), card: await cardFlow(root, mutation) };
  const startArgv = ['gcloud', 'compute', 'instances', 'start', 'hq-cloud', '--zone', 'asia-northeast3-a', '--project', 'example-project', '--async', '--quiet'];
  const expected = {
    tokenless: {
      none: 3, afterNone: { reads: [], runs: 0, sent: 0, stateDir: false, refused: true },
      wrong: 3, afterWrong: { reads: [], runs: 0, sent: 0, stateDir: false, refused: true }, dry: [0, true, 0, 0, ['dry-run'], true],
    },
    matrix: {
      dead: [0, 1, 1, []], unreadable: [3, 0, 1, ['decision-readable']], renewing: [3, 0, 0, ['hq-down']], nexus200: [3, 0, 0, ['hq-down']], ping: [3, 0, 0, ['hq-down']], lostPacket: [3, 0, 0, ['hq-down']],
      hold: [3, 0, 0, ['no-hold']], vmRunning: [3, 0, 0, ['vm-stopped']], noGeneration: [3, 0, 0, ['lease']],
    },
    pinned: { status: 0, closedLine: true, dry: 3, tokenless: 3, typed: 3, request3: 3, before: 1, after: 1, starts: 0, cards: 0 },
    apply: {
      one: {
        rc: 0, files: 1, decisionId: 'DEC-20261216-054000',
        d: ['B_CLOUD', 'ops', 'live', 'yes', 'CROWN', 'cli:control-1', false, 'hq-cloud', 'office-hq', 16],
        admitted: { ok: true, id: 'DEC-20261216-054000' }, start: startArgv, gcloudDir: '.config/elanous-dr/gcloud',
        ledger: [['starting', false, 'cli:control-1', 16], ['started', false, 'cli:control-1', 16]], drLedger: [['failover-door', 'live', 'starting'], ['failover-door', 'live', 'started']], telegram: [1, true],
      },
      reuse: [0, 1, 2, true], moved: [0, 2, 17, false], stale: [0, 3, false, 4],
      failed: [1, 1, ['starting', 'start-failed'], true],
    },
    card: {
      closed: [3, 0, false],
      requested: {
        sent: 0, cards: 1, cardArgs: ['dr-tg.py', 'card', true], idShape: true, body: ['office-hq', 16, 'hq-cloud', 1800, 'office dark'],
        text: [true, true], again: 3, cardsAfterAgain: 1, ledger: ['card-sent'],
      },
      silent: [0, 0, true],
      yes: [0, 1, 1, true, true, false, 'started', true], twice: [0, 1],
      no: [0, 0, 0, true, 'declined', true],
      quiet: [0, 0, true, 'expired', true], lateYes: [0, 0, true, 0],
      moved: [3, 0, 0, true, 'refused', 'card-matches', true],
      cancelled: { cancel: [0, 0, 1], none: ['NONE', 'no', true, null], closed: [true, false], ledger: 'cancelled', told: true, noReason: 2, tick: [0, 0] },
      failed: [1, false, ['card-failed']],
      evidence: { ticks: [1, 1], asked: 0, kept: ['{"id":"FOV-OLD","expiresAt":99999999999}', '{torn-1', '{torn-2'], names: 5, fresh: true,
        ledger: ['request-unreadable', 'request-unreadable', 'request-unreadable', 'card-sent'] },
      noName: [3, 0, true],
    },
  };
  return { seen, expected };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const { seen, expected } = await doorProof(ctx.universeRoot, false);
  ctx.recorder.event('dr-failover-door', seen);
  return JSON.stringify(seen) === JSON.stringify(expected) ? { ok: true }
    : { ok: false, reason: 'DR failover door evidence', diff: JSON.stringify({ seen, expected }) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-DR-FAILOVER-DOOR-PROOF', title: 'DR-FAILOVER-DOOR: tokenless apply rc 3 before any read or write · the door opens only on ladder DOWN ∧ no hold ∧ VM stopped · fenced B_CLOUD decision, reuse, ledgers and crown card outcomes', run },
];
