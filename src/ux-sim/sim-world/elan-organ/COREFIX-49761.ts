import { join, resolve } from 'node:path';
import { mkdirSync, utimesSync } from 'node:fs';
import { runDailyCanary, readDailyCanary } from '../../../kit/elan-canary/daily.js';
import { goalHolds, readTriggerDecl, openTriggerRegistry, registerTrigger, tickTriggers, listFires } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49761',
  title: 'Daily trigger requires the durable completed UTC-day canary',
  async run(ctx) {
    const source = resolve(import.meta.dir, '../../../..');
    const repo = join(ctx.universeRoot, 'hq-repo');
    mkdirSync(repo, { recursive: true });
    for (const args of [['init', '-q'], ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-qm', 'fixture']]) {
      const r = Bun.spawnSync(['git', '-C', repo, ...args], { stdout: 'pipe', stderr: 'pipe' });
      if (r.exitCode !== 0) throw new Error(new TextDecoder().decode(r.stderr));
    }
    const decl = readTriggerDecl('graphs/triggers/elan-canary-mission.yaml', source);
    const today = new Date().toISOString().slice(0, 10);
    const now = () => new Date();
    const window = `${today}T00:00:00.000Z`;
    const policy = { template: 'mission', owner: 'TC', goal: 'test', doneWhen: ['done'] };
    const holds = (root: string) => goalHolds(decl, window, { stateRoot: root, seatState: root }).ok;
    const tick = async (root: string, label: string) => {
      const db = openTriggerRegistry(join(ctx.universeRoot, `registry-${label}`));
      const start = new Date(`${today}T07:20:00.000Z`);
      utimesSync(join(root, 'elan-canary/daily.sqlite'), start, start);
      let clock = start;
      let stage = '';
      try {
        registerTrigger(db, decl, { now: start });
        const deps = { now: () => clock, vars: { stateRoot: root, seatState: root },
          runGraph: async (_decl: unknown, input: { stage: string }, runId: string) => { stage = input.stage; return { status: 'done' as const, runId }; },
          postCard: async () => 'card', scheduleAction: async () => {} };
        await tickTriggers(db, deps);
        clock = new Date(start.getTime() + 60_000);
        await tickTriggers(db, deps);
        return { stage, status: listFires(db, decl.graphId)[0]?.status };
      } finally { db.close(); }
    };
    const runningRoot = join(ctx.universeRoot, 'running');
    let finish!: (value: any) => void;
    let opened!: () => void;
    const ready = new Promise<void>(r => { opened = r; });
    const pending = new Promise<any>(r => { finish = r; });
    const running = runDailyCanary({ stateRoot: runningRoot, policy, now, repo: () => repo,
      open: async () => { opened(); return { handle: { id: 'run', done: pending }, close() {} } as any; } });
    await ready;
    const runningRow = readDailyCanary(runningRoot)[0];
    const runningGoal = holds(runningRoot);
    const runningTick = await tick(runningRoot, 'running');
    finish({ verdict: 'done', hints: [], reason: 'done' });
    await running;
    const doneGoal = holds(runningRoot);
    const failedRoot = join(ctx.universeRoot, 'failed');
    const failed = await runDailyCanary({ stateRoot: failedRoot, policy, now, repo: () => repo,
      open: async () => ({ refused: 'failed' }) });
    const failedGoal = holds(failedRoot);
    const failedTick = await tick(failedRoot, 'failed');
    const doneTick = await tick(runningRoot, 'done');
    const oldRoot = join(ctx.universeRoot, 'yesterday');
    await runDailyCanary({ stateRoot: oldRoot, policy, now: () => new Date(Date.parse(window) - 1000), repo: () => repo,
      open: async () => ({ handle: { id: 'old', done: Promise.resolve({ verdict: 'done', hints: [], reason: 'done' }) }, close() {} } as any) });
    const oldGoal = holds(oldRoot);
    const errors: string[] = [];
    const check = (part: string, expected: unknown, observed: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(observed)) errors.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    check('C1', { running: false, done: true }, { running: runningGoal, done: doneGoal });
    check('E1', { failed: false, done: true, yesterday: false }, { failed: failedGoal, done: doneGoal, yesterday: oldGoal });
    check('U1', { runningStatus: 'running', failedStatus: 'failed', runningTick: { stage: 'live', status: 'dispatched' }, failedTick: { stage: 'live', status: 'dispatched' }, doneTick: { stage: 'live', status: 'done' } },
      { runningStatus: runningRow?.status, failedStatus: failed.status, runningTick, failedTick, doneTick });
    if (errors.length) throw new Error(errors.join('\u2028'));
    return { ok: true };
  },
}];
