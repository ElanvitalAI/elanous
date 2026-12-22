import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, finish, submit } from '../../../kit/gate-desk/index.js';
import { loadJobKinds, liveLaunch } from '../../../kit/gate-desk/live.js';
import { cancelDeskJob, processIdentity } from '../../../kit/gate-desk/runner.js';
import type { SimWorldScenario } from '../types.js';

const prefix = 'GOAL-DESK-LANE-CAP-LAND-FINISHER-PROOF';
export const simWorldScenarios: readonly SimWorldScenario[] = [
  ...['restart', 'overload', 'tick-budget', 'lane-cap'].map((edge): SimWorldScenario => ({
    id: edge === 'restart' ? prefix : `${prefix}-${edge}`, title: `Desk admission after ${edge}`,
    async run(context) {
      const { universeRoot, recorder } = context;
      let kinds = loadJobKinds();
      // Independent controls: removing either cap or tick budget must fail its own scene.
      if (edge === 'tick-budget' || edge === 'lane-cap') kinds = { ...kinds, desk: { ...kinds.desk,
        admission: { ...kinds.desk.admission!, kindCaps: {}, ...(edge === 'lane-cap' ? { laneCap: 3 } : {}) } } };
      let now = Date.parse('2026-12-21T20:05:00Z');
      let store = fileDeskStore(join(universeRoot, 'desk'), () => now);
      for (let i = 0; i < 140; i++) submit(store, kinds, { kind: 'land-finisher', by: 'sim', params: { batch: String(i) } }, now);
      store = fileDeskStore(store.root, () => now); // restart: no in-memory admission counters survive
      let pid = 1000;
      const tick = (load: number) => dispatchOnce(store, kinds, { nowMs: now++, runnerHost: 'sim', alive: () => true,
        kill: () => {}, room: () => [], launch: () => ++pid, loadPerCore: () => load });
      if (edge === 'overload') {
        for (const load of [3, NaN, Infinity]) {
          const r = tick(load);
          recorder.event('synthetic-hq-load', { load: String(load), launched: r.launched.length });
          if (r.launched.length || r.running) return { ok: false, diff: 'Overloaded or unmeasured HQ admitted work' };
        }
      }
      if (edge === 'tick-budget' || edge === 'lane-cap') {
        const r = tick(0);
        recorder.event('synthetic-policy-budget', { edge, launched: r.launched.length });
        return { ok: r.launched.length === (edge === 'lane-cap' ? 3 : 4), diff: 'Admission control did not enforce its independent budget' };
      }
      let total = 0;
      while (total < 140) {
        const r = tick(0);
        recorder.event('synthetic-desk-tick', { launched: r.launched.length, running: r.running });
        if (!r.launched.length || r.launched.length > 4 || r.running > 4) return { ok: false, diff: 'Backlog burst exceeded four runners' };
        total += r.launched.length;
        if (tick(0).launched.length) return { ok: false, diff: 'A second tick overfilled restored running jobs' };
        for (const j of store.list().filter(j => j.status === 'running')) finish(store, j.key, j.attempt, { rc: 0 }, now);
      }
      if (edge === 'restart') for (const suffix of ['overload', 'tick-budget', 'lane-cap', 'cancel']) {
        const scene = simWorldScenarios.find(s => s.id === `${prefix}-${suffix}`)!;
        const result = await scene.run({ ...context, universeRoot: join(universeRoot, suffix) });
        if (!result.ok) return result;
      }
      return { ok: true };
    },
  })),
  {
    id: `${prefix}-cancel`, title: 'Cancellation stops the exact group and reaps an orphan that ignores TERM',
    async run({ universeRoot, recorder }) {
      const kinds = loadJobKinds();
      const store = fileDeskStore(join(universeRoot, 'desk'));
      const job = submit(store, kinds, { kind: 'land-finisher', by: 'sim', params: { batch: 'cancel' } }, Date.now()).job;
      const marker = join(universeRoot, 'pids');
      const payload = join(universeRoot, 'payload.mjs');
      // The middle process exits without waiting: the supervisor must adopt and reap its child.
      writeFileSync(payload, `import { spawn } from 'node:child_process';\nconst c = spawn('python3', ['-c', ${JSON.stringify("import os,signal,time; signal.signal(signal.SIGTERM, signal.SIG_IGN); open(" + JSON.stringify(marker) + ", 'w').write(str(os.getpid())); time.sleep(60)")}], {stdio:'ignore'}); c.unref(); setInterval(() => {}, 1000);`);
      let pgid = 0;
      dispatchOnce(store, kinds, { nowMs: Date.now(), runnerHost: hostname(), alive: () => true,
        room: () => [], kill: () => {}, loadPerCore: () => 0, detachedRunner: true, runnerIdentity: processIdentity,
        launch: j => (pgid = liveLaunch(j, undefined, payload)) });
      try {
        const until = Date.now() + 5000; // not-policy: scene startup deadline
        while (!existsSync(marker) && Date.now() < until) await Bun.sleep(20);
        if (!existsSync(marker)) return { ok: false, diff: 'Synthetic child did not start' };
        const descendant = Number(readFileSync(marker, 'utf8'));
        const result = await cancelDeskJob(store, job.key, { by: 'sim', why: 'synthetic cancel' }, 5000);
        const events = readFileSync(join(store.root, 'events.jsonl'), 'utf8');
        const gone = processIdentity(descendant) === null && processIdentity(pgid) === null;
        recorder.event('synthetic-cancel', { gone, status: result?.status });
        return { ok: gone && result?.status === 'cancelled' && events.includes('cancel-reaped'), diff: 'Process tree, zombie, or cancellation receipt did not match' };
      } finally {
        if (pgid > 1) {
          try { process.kill(-pgid, 'SIGTERM'); } catch { /* gone */ }
          const until = Date.now() + 5000; // not-policy: bounded scene cleanup
          while (processIdentity(pgid) !== null && Date.now() < until) await Bun.sleep(20);
        }
      }
    },
  },
];
