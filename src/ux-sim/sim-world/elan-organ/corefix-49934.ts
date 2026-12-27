import { createFleetPool, loadFleetPoolPolicy, type AttemptContext, type BodyFact, type FleetPool, type TaskResult } from '../../../worker/fleet-pool.js';
import type { SimWorldScenario } from '../types.js';

function fixture(timeout = false) {
  let now = 1000;
  let rss = 600;
  const runs = new Map<string, { ctx: AttemptContext; finish: (r: TaskResult) => void }>();
  const notifications: { taskId: string; ok: boolean; summary: string }[] = [];
  const base = loadFleetPoolPolicy();
  const policy = timeout ? { ...base, leaseTtlS: 100000000, timeoutMin: { light: 1, artifact: 1, heavy: 1, stateful: 1, interactive: 1 } } : base;
  const pool = createFleetPool({ captain: 'parent', deliver: n => notifications.push(n), policy, ports: {
    now: () => now, account: () => ({ concurrency: null, factor: 1 }), store: key => key,
    bodies: (): BodyFact[] => [{ id: 'body', host: 'host', kind: 'in-process', universe: 'test', online: true, freeSlots: 100,
      ramFreeMb: 2000, rssByLevel: { L1: { rssMb: rss, at: now } } }],
    run: (env, _body, ctx) => new Promise(finish => runs.set(env.taskId, { ctx, finish })),
  } });
  const launch = (p: FleetPool, taskId: string, origin?: string) => {
    const result = p.launch({ taskId, description: 'synthetic RSS', prompt: '', payer: null, universe: 'test', bodies: ['in-process'], isolationLevel: 'L1' }, origin);
    return result.accepted ? result.placement.kind : `rejected:${result.reason}`;
  };
  return { pool, runs, notifications, launch, time: (n: number) => { now = n; }, rss: (n: number) => { rss = n; } };
}

async function eviction(timeout: boolean): Promise<string[]> {
  const w = fixture(timeout); const bad: string[] = [];
  const check = (name: string, got: unknown, expected: unknown) => { if (got !== expected) bad.push(`${name}: expected ${expected}, observed ${got}`); };
  try {
    check('ordinary launch', w.launch(w.pool, 'victim'), 'run');
    w.rss(2100); w.pool.tick();
    check('eviction abort', w.runs.get('victim')?.ctx.signal.aborted, true);
    if (timeout) {
      w.time(61000); w.pool.tick();
      check('no timeout at boundary', w.notifications.length, 0);
    }
    w.rss(600); w.time(timeout ? 500000001 : 92001); w.pool.tick();
    if (timeout) {
      w.pool.tick();
      check('timeout delivered once', w.notifications.length, 1);
      check('timeout is failure', w.notifications[0]?.ok, false);
      check('timeout reason', w.notifications[0]?.summary, 'timeout after 1 min on host');
    }
    w.runs.get('victim')?.ctx.heartbeat();
    w.runs.get('victim')?.ctx.checkpoint('late', {});
    check('unsettled reservation', w.pool.snapshot().live, 1);
    check('unsettled admission', w.launch(w.pool, 'waiting'), 'wait');
    w.runs.get('victim')?.finish({ ok: false, output: 'aborted' });
    await Promise.resolve();
    if (timeout) check('late settlement does not notify twice', w.notifications.length, 1);
    check('settled admission', w.runs.has('waiting'), true);
  } finally { w.pool.cancel('done'); }
  return bad;
}

function split(childFirst: boolean): string[] {
  const w = fixture(); const bad: string[] = [];
  const check = (name: string, got: unknown, expected: unknown) => { if (got !== expected) bad.push(`${name}: expected ${expected}, observed ${got}`); };
  let child: FleetPool | undefined;
  try {
    check('parent initial', w.launch(w.pool, 'parent-initial'), 'run');
    check('child initial', w.launch(w.pool, 'child-initial', 'child'), 'run');
    child = w.pool.split('child', () => {});
    check(childFirst ? 'child fitting' : 'parent fitting', w.launch(childFirst ? child : w.pool, 'fits'), 'run');
    check('child full', w.launch(child, 'child-waits'), 'wait');
    check('parent full', w.launch(w.pool, 'parent-waits'), 'wait');
    check('actual running count', w.runs.size, 3);
  } finally { w.pool.cancel('done'); child?.cancel('done'); }
  return bad;
}

function splitEviction(childFirst: boolean): string[] {
  const w = fixture(); const bad: string[] = [];
  const check = (name: string, got: unknown, expected: unknown) => { if (got !== expected) bad.push(`${name}: expected ${expected}, observed ${got}`); };
  let child: FleetPool | undefined;
  try {
    check('parent initial', w.launch(w.pool, 'parent-victim'), 'run');
    check('child initial', w.launch(w.pool, 'child-victim', 'child'), 'run');
    child = w.pool.split('child', () => {});
    // not-policy: this sample exceeds the shared budget only when both attempts are counted.
    w.rss(1500);
    (childFirst ? child : w.pool).tick();
    (childFirst ? w.pool : child).tick();
    check('first pool aborted', w.runs.get(childFirst ? 'child-victim' : 'parent-victim')?.ctx.signal.aborted, true);
    check('other pool still running', w.runs.get(childFirst ? 'parent-victim' : 'child-victim')?.ctx.signal.aborted, false);
  } finally { w.pool.cancel('done'); child?.cancel('done'); }
  return bad;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49934', title: 'Evicted reservations survive expiry and split pools share host reservations',
  async run(ctx) {
    const lease = await eviction(false); const timeout = await eviction(true);
    const failures = [ ['lease', lease], ['timeout', timeout], ['split-parent-first', split(false)], ['split-child-first', split(true)], ['evict-parent-first', splitEviction(false)], ['evict-child-first', splitEviction(true)] ] as const;
    const all = ['C1', 'E1', 'U1'].flatMap(row => failures.flatMap(([part, errors]) => errors.map(error => `${row}/${part} ${error}`)));
    if (all.length) throw new Error(all.join('\u2028'));
    ctx.recorder.event('corefix-49934', { entry: 'FleetPool.launch/tick/split', universe: 'test' });
    return { ok: true };
  },
}];
