import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentHome } from '../../../loop-agent/memory.js';
import { runCoordinatorTickCli } from '../../../loop-agent/tick-cli.js';
import { beginAgentTickResult } from '../../../loop-agent/trigger-tick-receipt.js';
import { finishLaunch } from '../../../loops/trigger-launch.js';
import { runLockedTick } from '../../../kit/tick-lock/locked-tick.js';
import { listFires, openTriggerRegistry, refillable, registerTrigger, tickTriggers, type TriggerDecl, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LOCKED-TICK-KEEPS-ITS-WAIT',
  title: 'A locked agent tick retains its scheduled wait',
  async run(ctx) {
    const root = ctx.universeRoot;
    const db = openTriggerRegistry(root);
    let clock = Date.parse('2026-12-22T15:50:00.000Z');
    let release!: () => void;
    let entered!: () => void;
    const ready = new Promise<void>(r => { entered = r; });
    const held = new Promise<void>(r => { release = r; });
    let runs = 0;
    const home = agentHome(root, 'run-doctor');
    const manual = runLockedTick(home, async () => { entered(); await held; return { at: '2026-12-22T15:49:00.000Z' }; }, () => new Date(clock));
    const errors: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      if (actual !== expected) errors.push(`${name}: expected ${String(expected)}, got ${String(actual)}`);
    };
    try {
      await ready;
      const holderBefore = readFileSync(join(home, 'tick-holder.json'), 'utf8');
      const graphId = ['run-doctor', 'agent'].join('-');
      const decl: TriggerDecl = { graphId, loopAgent: 'run-doctor', file: 'graphs/triggers/run-doctor-agent.yaml', owner: 'RUN-DOCTOR', cron: '50 * * * *', timeZone: 'UTC', goal: { kind: 'file-mtime', path: join(root, 'goal') }, goalDeadlineMin: 10, maxAttempts: 2, backoffSec: [60], cutoverAfter: 0, staleAfterMin: 60 };
      registerTrigger(db, decl, { now: new Date(clock) });
      const deps: TriggerTickDeps = { tickLimit: 1, now: () => new Date(clock), vars: { stateRoot: root, seatState: root }, postCard: async () => 'card', scheduleAction: async () => {}, runGraph: async (_row, input, runId) => {
        runs++;
        const context = join(root, 'cut-context.json');
        writeFileSync(context, JSON.stringify({ graphId, runId, input }));
        beginAgentTickResult(root, 'run-doctor', context); // the tick began and was cut: its reserved receipt stays
        return { status: 'done', runId };
      } };
      await tickTriggers(db, deps);
      const first = listFires(db, 'run-doctor-agent')[0];
      const wait = () => db.query('SELECT since FROM tick_waits WHERE graph = ?').get('run-doctor-agent') as { since: string } | null;
      check('C1 pending status', first?.status, 'retry-wait');
      check('C1 original waiting time', wait()?.since, '2026-12-22T15:50:00.000Z');
      check('U1 scheduled graph did not run while lock held', runs, 0);
      clock += 60_000;
      await tickTriggers(db, deps);
      check('C1 repeated wait status', listFires(db, 'run-doctor-agent')[0]?.status, 'retry-wait');
      check('C1 waiting time after retry', wait()?.since, '2026-12-22T15:50:00.000Z');
      check('E1 running tick holder unchanged', readFileSync(join(home, 'tick-holder.json'), 'utf8'), holderBefore);
      release();
      const manualResult = await manual;
      check('E1 manual tick completes', 'at' in manualResult ? manualResult.at : 'skipped', '2026-12-22T15:51:00.000Z');
      clock += 60_000;
      await tickTriggers(db, deps);
      check('C1 waiting run starts after release', runs, 1);
      check('C1 a cut tick is not success', listFires(db, graphId)[0]?.status, 'retry-wait');
      // The guardian's pulse and the heal loop have a graph of their own that writes no receipt: a good run is one run.
      const rootOwn = join(root, 'own-door'), dbOwn = openTriggerRegistry(rootOwn);
      try {
        let own = 0;
        const ownId = 'sim-own-door';
        registerTrigger(dbOwn, { ...decl, graphId: ownId, loopAgent: ownId }, { now: new Date(clock) });
        clock = Date.parse('2026-12-22T15:55:00.000Z');
        const ownDeps: TriggerTickDeps = { ...deps, vars: { stateRoot: rootOwn, seatState: rootOwn }, runGraph: async (_row, _input, runId) => { own++; return { status: 'done', runId }; } };
        for (let minute = 0; minute < 4; minute++) { await tickTriggers(dbOwn, ownDeps); clock += 60_000; }
        check('U1 an agent without a receipt runs once', own, 1);
        check('U1 its run is not put back', listFires(dbOwn, ownId)[0]?.status, 'dispatched');
      } finally { dbOwn.close(); }

      // A second window: acquire the real lock only after dispatch has checked it.
      clock = Date.parse('2026-12-22T16:50:00.000Z');
      let releaseRace!: () => void;
      let raceReady!: () => void;
      const raceEntered = new Promise<void>(r => { raceReady = r; });
      const raceHeld = new Promise<void>(r => { releaseRace = r; });
      const priorContext = process.env.ELANOUS_GRAPH_CONTEXT;
      let raceManual: ReturnType<typeof runLockedTick> | undefined;
      let launches = 0;
      const raceDeps: TriggerTickDeps = { ...deps, runGraph: async (_row, input, runId) => {
        launches++;
        raceManual = runLockedTick(home, async () => { raceReady(); await raceHeld; return { at: new Date(clock).toISOString() }; });
        await raceEntered;
        const context = join(root, 'race-context.json');
        writeFileSync(context, JSON.stringify({ graphId, runId, input }));
        process.env.ELANOUS_GRAPH_CONTEXT = context;
        try {
          await runCoordinatorTickCli({ id: 'run-doctor', json: true }, { stateRoot: root, now: new Date(clock), loadCard: () => null, staleSec: () => undefined, print: () => {}, setExitCode: () => {} });
        } finally {
          if (priorContext === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT; else process.env.ELANOUS_GRAPH_CONTEXT = priorContext;
        }
        return { status: 'done', runId };
      } };
      try {
        await tickTriggers(db, raceDeps);
        check('C1 race stays pending', listFires(db, graphId)[0]?.status, 'retry-wait');
        check('C1 race waiting timestamp', wait()?.since, '2026-12-22T15:50:00.000Z');
        check('U1 race launched once', launches, 1);
        check('E1 race holder remains locked', !!raceManual, true);
      } finally { releaseRace(); if (raceManual) await raceManual; }
      // Detached launch: the real collector must inspect the same per-run receipt,
      // including when the graph ledger reports done before collection.
      const root2 = join(root, 'detached');
      const db2 = openTriggerRegistry(root2);
      const home2 = agentHome(root2, 'run-doctor');
      let release2!: () => void;
      let ready2!: () => void;
      const entered2 = new Promise<void>(r => { ready2 = r; });
      const held2 = new Promise<void>(r => { release2 = r; });
      let manual2: ReturnType<typeof runLockedTick> | undefined;
      let count2 = 0;
      try {
        registerTrigger(db2, decl, { now: new Date(clock) });
        const detached: TriggerTickDeps = { ...deps, vars: { stateRoot: root2, seatState: root2 }, launcher: {
          root: process.cwd(), timeouts: { defaultSec: 120, perGraph: {}, lagWarnSec: 60, deferSec: 30, hqMax: 12 },
          alive: () => false, stop: () => 'not stopped', ledgerStatus: () => 'done',
          start: async launch => {
            count2++;
            manual2 = runLockedTick(home2, async () => { ready2(); await held2; return { at: new Date(clock).toISOString() }; });
            await entered2;
            const context = join(root2, 'context.json');
            writeFileSync(context, JSON.stringify({ graphId, runId: launch.runId, input: JSON.parse(launch.inputJson) }));
            const old = process.env.ELANOUS_GRAPH_CONTEXT;
            process.env.ELANOUS_GRAPH_CONTEXT = context;
            try { await runCoordinatorTickCli({ id: 'run-doctor', json: true }, { stateRoot: root2, now: new Date(clock), loadCard: () => null, staleSec: () => undefined, print: () => {}, setExitCode: () => {} }); }
            finally { if (old === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT; else process.env.ELANOUS_GRAPH_CONTEXT = old; }
            finishLaunch(db2, launch.runId, 'done', new Date(clock).toISOString());
            return { pid: 1, pidStartedAt: new Date(clock).toISOString() };
          },
        } };
        await tickTriggers(db2, detached);
        await tickTriggers(db2, detached);
        check('C1 detached race pending', listFires(db2, graphId)[0]?.status, 'retry-wait');
        check('C1 detached race timestamp', (db2.query('SELECT since FROM tick_waits WHERE graph = ?').get(graphId) as { since: string } | null)?.since, '2026-12-22T16:50:00.000Z');
        check('U1 detached launch count', count2, 1);
      } finally { if (release2) release2(); if (manual2) await manual2; db2.close(); }
      // Two real registry processes race while a third process holds the agent lock.
      // A later agent is also waiting: after a process interruption, refill must
      // still choose the older agent for the single free slot.
      const root3 = join(root, 'queue');
      const db3 = openTriggerRegistry(root3);
      const oldId = 'sim-old-agent', newId = 'sim-new-agent';
      const oldDecl: TriggerDecl = { ...decl, graphId: oldId, loopAgent: 'sim-old', cron: '* * * * *', owner: 'SIM', file: decl.file };
      const newDecl: TriggerDecl = { ...oldDecl, graphId: newId, loopAgent: 'sim-new' };
      const base = '2026-12-22T17:00:00.000Z';
      const later = '2026-12-22T17:01:00.000Z';
      const childFile = new URL('./locked-wait-process.ts', import.meta.url).pathname;
      const spawn = (mode: string, mark: string, at: string) => Bun.spawn([process.execPath, childFile, mode, root3, mark, at], { stdout: 'pipe', stderr: 'pipe' });
      const holderMark = join(root3, 'holder'), markA = join(root3, 'worker-a'), markB = join(root3, 'worker-b');
      const waitFile = async (path: string) => {
        for (let i = 0; i < 1000 && !existsSync(path); i++) await Bun.sleep(10);
        if (!existsSync(path)) throw new Error(`child did not signal ${path}`);
      };
      const holder3 = spawn('holder', holderMark, base);
      let a: ReturnType<typeof Bun.spawn> | undefined, b: ReturnType<typeof Bun.spawn> | undefined, cut: ReturnType<typeof Bun.spawn> | undefined;
      try {
        registerTrigger(db3, oldDecl, { now: new Date(base) });
        await waitFile(`${holderMark}.ready`);
        a = spawn('tick', markA, base); b = spawn('tick', markB, base);
        await Promise.all([waitFile(`${markA}.ready`), waitFile(`${markB}.ready`)]);
        writeFileSync(`${markA}.go`, 'go'); writeFileSync(`${markB}.go`, 'go');
        const codes = await Promise.all([a.exited, b.exited]);
        check('C1 concurrent processes exit', codes.join(','), '0,0');
        check('C1 concurrent claim count', listFires(db3, oldId).length, 1);
        check('C1 concurrent claim remains waiting', listFires(db3, oldId)[0]?.status, 'retry-wait');
        const queue = () => (db3.query('SELECT graph, since FROM tick_waits ORDER BY since, graph').all() as { graph: string; since: string }[]).map(r => `${r.graph}@${r.since}`).join(',');
        check('C1 concurrent waiting timestamp', queue(), 'sim-old-agent@2026-12-22T17:00:00.000Z');
        registerTrigger(db3, newDecl, { now: new Date(later) });
        let releaseYounger!: () => void;
        let enteredYounger!: () => void;
        const youngerReady = new Promise<void>(r => { enteredYounger = r; });
        const youngerHeld = new Promise<void>(r => { releaseYounger = r; });
        const youngerManual = runLockedTick(agentHome(root3, 'sim-new'), async () => { enteredYounger(); await youngerHeld; return { at: later }; });
        const queueDeps: TriggerTickDeps = { ...deps, now: () => new Date(later), vars: { stateRoot: root3, seatState: root3 } };
        try {
          await youngerReady;
          await tickTriggers(db3, queueDeps);
          check('C1 older agent ahead of younger', queue(), 'sim-old-agent@2026-12-22T17:00:00.000Z,sim-new-agent@2026-12-22T17:01:00.000Z');
        } finally { releaseYounger(); await youngerManual; }
        const cutMark = join(root3, 'worker-cut');
        cut = spawn('cut', cutMark, later);
        await waitFile(`${cutMark}.ready`);
        cut.kill('SIGKILL');
        check('C1 interrupted process exits nonzero', (await cut.exited) === 0, false);
        check('C1 interrupted pass keeps both places', queue(), 'sim-old-agent@2026-12-22T17:00:00.000Z,sim-new-agent@2026-12-22T17:01:00.000Z');
        writeFileSync(`${holderMark}.release`, 'release');
        check('E1 holder process completes', await holder3.exited, 0);
        // Close and reopen the same registry as after a process cut.
        db3.close();
        const reopened = openTriggerRegistry(root3);
        try {
          check('C1 first refill after interruption', refillable(reopened, queueDeps).join(','), 'sim-old-agent');
          check('C1 persisted waiting timestamps', (reopened.query('SELECT graph, since FROM tick_waits ORDER BY since, graph').all() as { graph: string; since: string }[]).map(r => `${r.graph}@${r.since}`).join(','), 'sim-old-agent@2026-12-22T17:00:00.000Z,sim-new-agent@2026-12-22T17:01:00.000Z');
        } finally { reopened.close(); }
      } finally {
        writeFileSync(`${holderMark}.release`, 'release');
        await holder3.exited;
        try { db3.close(); } catch { /* already closed */ }
      }
      if (errors.length) return { ok: false, reason: 'locked tick wait', diff: errors.join('\u2028') };
      return { ok: true };
    } finally { release(); await manual; db.close(); }
  },
}];
