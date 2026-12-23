// TRAIN-MANAGER-ACT-STUCK — 12-22 14:40 KST: the train manager prescribed «repair the PR» for a reason that names no PR
// (train.shard:unmeasured, 15 rows on 6 servers). The door refused 215 times in 16 h, and nothing new is prescribed while a task is
// pending. Real: refusal counting, route policy, the live doors, the ask file, the serve loop. Replaced: clock, PR facts, the train run.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveManagerDoors, managerLedgerTick, type ManagerDoors } from '../../../land-graph/train/manager-act.js';
import { readTrainRecheck } from '../../../land-graph/train/recheck.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { serveQueue, type QueueLine, type ServeDeps } from '../../../land-graph/train/queue.js';
import type { TrainRunResult } from '../../../land-graph/train/body.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const T0 = Date.parse('2026-12-22T05:40:00Z'), MIN = 60_000;
const sha = (n: number) => n.toString(16).padStart(40, '0');
type Row = Record<string, unknown>;
const lines = (file: string): Row[] => readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l) as Row);

/** One landing ledger at `now`: `n` shard rows no server measured, on `hosts`. */
function refusals(root: string, now: number, hosts: readonly string[], extra: Row[] = []) {
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  const at = new Date(now - 1000).toISOString();
  writeFileSync(join(root, 'land-graph', 'train.jsonl'), hosts.flatMap(host => [1, 2, 3].map(() => JSON.stringify({ at, event: 'train.shard', shard: 'ratchet', host, verdict: 'unmeasured', detail: `ratchet@${host} rc=2` }))).join('\n') + '\n');
  writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), extra.map(r => JSON.stringify({ at, ...r })).join('\n') + '\n');
}
const book = (root: string) => lines(join(root, 'land-graph', 'manager-prescriptions.jsonl'));

export async function noPrRoute(root: string) {
  refusals(root, T0, ['host-a', 'host-b']);
  await managerLedgerTick(root, new Date(T0), liveManagerDoors(root, new Date(T0), async () => null));
  const many = { rows: book(root), ask: readTrainRecheck(root) };
  // one server only: the server's own door, which needs no PR
  const one: string[] = [], alone = join(root, 'one'); refusals(alone, T0, ['host-a']);
  await managerLedgerTick(alone, new Date(T0), { execute: async t => { one.push(t.door); return 'sim'; }, escalate: () => 'sim' });
  return { rows: many.rows.map(r => `${r.event}:${r.reason}:${r.door}:${r.owner}`), hosts: [...many.ask?.hosts ?? []].sort(), one };
}

export async function stuckDoor(root: string) {
  const ran: string[] = [];
  const doors: ManagerDoors = { escalate: () => 'sim', async execute(t) { if (t.reason === 'pregate-red' && t.deadline < '2026-12-22T07') throw Error('Unmeasured PR heads: 101'); ran.push(t.reason); return 'sim'; } };
  const tick = async (min: number) => { refusals(root, T0 + min * MIN, [], [{ event: 'refused', cls: 'pregate-red', pr: 101 }, { event: 'refused', cls: 'no-receipt', pr: 102 }]); await managerLedgerTick(root, new Date(T0 + min * MIN), doors); };
  await tick(0); await tick(30);
  const before = [...ran]; await tick(61); await tick(62);
  const rows = book(root);
  return { before, after: ran.slice(before.length).sort(), errors: rows.filter(r => r.event === 'door-error').length, expired: rows.filter(r => r.event === 'prescription-expired').map(r => r.reason) };
}

/** `silent`: the door never settles, asked 50 ms before its deadline · `no-mail`: telling the owner's up fails at the hour. */
export async function deafDoor(root: string, kind: 'silent' | 'no-mail') {
  let ran = 0;
  const doors: ManagerDoors = { escalate: () => { if (kind === 'no-mail') throw Error('mail store busy'); return 'sim'; },
    execute: t => { if (t.deadline >= '2026-12-22T07') { ran++; return Promise.resolve('sim'); } return kind === 'silent' ? new Promise<string>(() => {}) : Promise.reject(Error('refused')); } };
  const tick = async (ms: number) => { refusals(root, T0 + ms, [], [{ event: 'refused', cls: 'pregate-red', pr: 101 }]); await managerLedgerTick(root, new Date(T0 + ms), doors); };
  if (kind === 'silent') { // the first ask happens with 50 ms left
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    const act = { act: 'repair', code: 'pregate-red', category: 'judge', to: null, step: 0, count: 1, prs: 1, hosts: [], reason: 'sim', prIds: [101] };
    const task = { id: 'sim:old', door: 'judge-request', owner: 'REVIEW-LOOP', reason: 'pregate-red', count: 1, deadline: new Date(T0 + 60 * MIN).toISOString(), act };
    writeFileSync(join(root, 'land-graph', 'manager-act.json'), JSON.stringify({ at: T0, total: 1, pending: [task], leader: task, checked: false }));
    await tick(60 * MIN - 50);
  } else await tick(0);
  await tick(61 * MIN);
  return { ran, events: [...new Set(book(root).map(r => String(r.event)))].sort() };
}

/** Two doors in a row never answer, both with 1.5 s left: the second has only what the first left over. */
export async function twoSilent(root: string) {
  const at = T0 + 60 * MIN - 1500, deadline = new Date(T0 + 60 * MIN).toISOString();
  refusals(root, at, []);
  const pending = ['pregate-red', 'no-receipt'].map((code, i) => ({ id: `sim:${i}`, door: 'judge-request', owner: 'REVIEW-LOOP', reason: code, count: 1, deadline,
    act: { act: 'repair', code, category: 'judge', to: null, step: 0, count: 1, prs: 1, hosts: [], reason: 'sim', prIds: [101 + i] } }));
  writeFileSync(join(root, 'land-graph', 'manager-act.json'), JSON.stringify({ at: T0, total: 1, pending, checked: false }));
  const start = performance.now();
  await managerLedgerTick(root, new Date(at), { escalate: () => 'sim', execute: () => new Promise<string>(() => {}) });
  return { ms: Math.round(performance.now() - start), errors: book(root).filter(r => r.event === 'door-error').length };
}

/** A serve loop whose first run sends PR 1 back for a server's fault and PR 2 for its own; the ask comes `askMin` after the start. */
export async function recheckRun(root: string, askMin: number) {
  const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
  let clock = T0, queue: QueueLine[] = [{ pr: 1, note: 'p1' }, { pr: 2, note: 'p1' }];
  const runs: { min: number; prs: number[]; away: string[] }[] = [], ledger: Row[] = [];
  const horizon = Math.min(8, policy.intake.holdBackoffSec / 60 - 1);
  const deps: ServeDeps = {
    queue: { read: () => [...queue], take: prs => { queue = queue.filter(l => !prs.includes(l.pr)); }, requeue: ls => { queue = [...ls, ...queue]; } },
    resolve: async prs => ({ cars: prs.map(pr => ({ pr, head: sha(pr), files: [`src/sim/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: `${pr}-sim` })), skipped: [] }),
    async runTrain(cars, hooks) {
      runs.push({ min: (clock - T0) / MIN, prs: cars.map(c => c.pr).sort(), away: [...hooks?.pickPolicy?.check.avoidHosts ?? []] });
      return { status: 'done', path: [], runId: 'sim', landed: [], refused: [], culprits: [], deferred: [], trains: [], human: [], adjustments: [], speculation: { started: 0, kept: 0, discarded: 0 }, kpis: {} as TrainRunResult['kpis'],
        sentBack: cars.map(c => ({ pr: c.pr, why: c.pr === 1 ? 'combined check unmeasured' : 'review pending', ...(c.pr === 1 ? { infra: true } : {}), park: { head: c.head, backoff: true } })) };
    },
    recheckAsked: () => { const a = readTrainRecheck(root); return a && a.at <= clock ? a : null; },
    ledger: e => { ledger.push(e); }, wait: async () => { clock += MIN; }, now: () => clock, stop: () => clock > T0 + horizon * MIN,
  };
  const { askTrainRecheck } = await import('../../../land-graph/train/recheck.js');
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  askTrainRecheck(root, { id: 'sim', at: T0 + askMin * MIN, reason: 'train.shard:unmeasured', hosts: ['host-a'] });
  await serveQueue(deps, { ...policy, intake: { ...policy.intake, workers: 1 } });
  return { runs: runs.filter(r => r.min > 0), why: ledger.filter(r => r.event === 'train.unpark').map(r => `${r.pr}:${r.why}`), firstRun: runs.length > 0 };
}

const CASES: Record<string, (root: string) => Promise<string | null>> = {
  'NO-PR': async root => { const r = await noPrRoute(root);
    return JSON.stringify(r) === JSON.stringify({ rows: ['prescription:train.shard:unmeasured:train-recheck:TRAIN-MANAGER'], hosts: ['host-a', 'host-b'], one: ['fail-host'] }) ? null : JSON.stringify(r); },
  EXPIRES: async root => { const r = await stuckDoor(root);
    return r.before.join() === 'no-receipt' && r.after.join() === 'no-receipt,pregate-red' && r.errors === 2 && r.expired.join() === 'pregate-red' ? null : JSON.stringify(r); },
  SILENT: async root => { const r = await deafDoor(root, 'silent');
    return r.ran === 1 && r.events.join() === 'door-error,escalation,prescription,prescription-expired' ? null : JSON.stringify(r); },
  'TWO-SILENT': async root => { const r = await twoSilent(root); return r.errors === 2 && r.ms >= 1400 && r.ms < 2700 ? null : JSON.stringify(r); },
  'NO-MAIL': async root => { const r = await deafDoor(root, 'no-mail');
    return r.ran === 1 && r.events.join() === 'door-error,escalation-error,prescription,prescription-expired' ? null : JSON.stringify(r); },
  RECHECK: async root => { const r = await recheckRun(root, 3);
    return r.runs.length === 1 && r.runs[0]!.min <= 4 && r.runs[0]!.prs.join() === '1' && r.runs[0]!.away.includes('host-a') && r.why.join() === '1:recheck asked' ? null : JSON.stringify(r); },
  // an ask from before the car was held is not about it
  'OLD-ASK': async root => { const r = await recheckRun(root, -5); return r.firstRun && !r.runs.length && !r.why.length ? null : JSON.stringify(r); },
};
export const redOf = (name: string, root: string) => CASES[name]!(root);
export const CASE_NAMES = Object.keys(CASES);
export const simWorldScenarios: readonly SimWorldScenario[] = CASE_NAMES.map(name => ({
  id: `TRAIN-MANAGER-ACT-STUCK-${name}`, title: `The train manager's prescriptions keep moving: ${name}`,
  async run(ctx) { const red = await redOf(name, ctx.universeRoot); return red ? simWorldFailure(red) : { ok: true }; },
}));
