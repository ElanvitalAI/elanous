// HEAL-FIX-ORGAN-TICK-STALE-2612250522 — Stop Organ tick stale on pipeline-council from holding the line
// Replays the 2026-12-25T03:18:23.092Z cos/council/last-tick.json stale-tick evidence and WATCH waking pipeline-council.
// Drives catchTick + liveSurgery + trigger-registry tickTriggers against fake devices in ctx.universeRoot.
import { mkdirSync, utimesSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { watchHealPolicy } from '../../../kit/director-catch/heal.js';
import { catchTick } from '../../../kit/director-catch/live.js';
import { liveSurgery } from '../../../kit/director-catch/surgery-live.js';
import { readJson, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { tickDeps } from '../../../loops/trigger-cli.js';
import { loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, requestFire, tickTriggers } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const LAST_TICK_ISO = '2026-12-25T03:18:23.092Z';
const LAST_TICK_MS = Date.parse(LAST_TICK_ISO);
const MINUTE = 60_000;
const HEAD = 'a'.repeat(40);
const REPO = resolve(import.meta.dir, '../../../..');
const COUNCIL_REF = 'cos/council/last-tick.json';
const COUNCIL_KEY = `Organ tick stale:${COUNCIL_REF}`;

const HEALTHY_ORGANS = [
  'elan/organs/op/landing-audit.jsonl',
  'elan/organs/op/ceo-ticks.jsonl',
  'elan/organs/capacity-council/ticks.jsonl',
  'stage-meter/last-tick.json',
  'loop-agents/steward-mail/last-tick.json',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HEAL-FIX-ORGAN-TICK-STALE-2612250522',
    title: 'Stop Organ tick stale on pipeline-council from holding the line',
    async run(ctx) {
      const root = ctx.universeRoot;
      let nowMs = Date.parse('2026-12-25T05:22:00.000Z'); // 123.6 min after LAST_TICK_ISO (> 120 min)

      const touch = (rel: string, data: object, atMs: number) => {
        const at = new Date(atMs);
        writeJsonAtomic(join(root, rel), data);
        utimesSync(join(root, rel), at, at);
      };

      // Seed the observed stale cos/council/last-tick.json from 2026-12-25T03:18:23.092Z.
      touch(COUNCIL_REF, { at: LAST_TICK_ISO, line: 'prior meeting' }, LAST_TICK_MS);
      mkdirSync(join(root, 'land-graph'), { recursive: true });
      writeJsonAtomic(join(root, 'land-graph/train.jsonl'), {});

      const db = openTriggerRegistry(root);
      try {
        const councilDecl = readTriggerDecl('graphs/triggers/pipeline-council.yaml', REPO);
        const capDecl = readTriggerDecl('graphs/triggers/capacity-council.yaml', REPO);
        const unrelatedDecl = readTriggerDecl('graphs/triggers/judge-butler.yaml', REPO);
        registerTrigger(db, councilDecl, { now: new Date(LAST_TICK_MS), packageRoot: REPO });
        registerTrigger(db, capDecl, { now: new Date(LAST_TICK_MS), packageRoot: REPO });
        registerTrigger(db, unrelatedDecl, { now: new Date(LAST_TICK_MS), packageRoot: REPO });

        const pidGraph = new Map<number, string>();
        const launched: string[] = [];
        let nextPid = 20001;
        const killGraph = (g: string) => { for (const [pid, name] of pidGraph) if (name === g) pidGraph.delete(pid); };
        const deps = {
          ...tickDeps({
            now: () => new Date(nowMs),
            postCard: async () => 'card',
            launcher: {
              root: REPO,
              timeouts: loadRunTimeoutPolicy(),
              alive: (pid: number) => pidGraph.has(pid),
              stop: (pid: number) => { pidGraph.delete(pid); return 'stopped'; },
              start: async (req: { graphId: string }) => {
                launched.push(req.graphId);
                const pid = nextPid++;
                if (req.graphId === councilDecl.graphId) pidGraph.set(pid, req.graphId);
                return { pid, pidStartedAt: new Date(nowMs).toISOString() };
              },
            },
          }, REPO, root),
          tickLimit: 10,
          tickShort: undefined,
        };

        const runWatch = (atMs: number) => {
          const iso = new Date(atMs).toISOString();
          touch('land-rail/main-status.json', { head: HEAD, status: 'green', checkedAt: iso }, atMs);
          touch('loop-agents/heal/last-tick.json', { at: iso }, atMs);
          for (const rel of HEALTHY_ORGANS) touch(rel, { at: iso }, atMs);
          return catchTick(root, atMs, {
            decisions: [],
            snapshot: { at: atMs, count: 0 },
            hosts: () => ['left', 'right'],
            git: args => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? HEAD : '25' }),
            door: () => ({ rc: 0, out: '' }),
            surgery: liveSurgery(root, watchHealPolicy(), 'OP', () => 20),
          });
        };

        // 1. WATCH sees Organ tick stale on cos/council/last-tick.json and wakes pipeline-council.
        const w1 = runWatch(nowMs);
        ctx.recorder.event('watch-1', { active: w1.result.active });
        if (!w1.result.active.includes(COUNCIL_KEY)) {
          return simWorldFailure(JSON.stringify(w1.result.active), 'Expected Organ tick stale on cos/council/last-tick.json');
        }
        const heal1 = readJson<{ episodes: Record<string, { status: string; owner: string; evidence: string; writer?: string }> }>(
          join(root, 'loop-agents/fed-auditor/catch/heal.json'),
        );
        const ep1 = heal1?.episodes[COUNCIL_KEY];
        if (!ep1 || ep1.status !== 'open' || ep1.owner !== 'GUARDIAN' || ep1.evidence !== `last=${LAST_TICK_ISO}` || ep1.writer !== 'pipeline-council') {
          return simWorldFailure(JSON.stringify(ep1), 'Expected open GUARDIAN episode with 2026-12-25T03:18:23.092Z evidence and pipeline-council writer');
        }
        const wakeRow = db.query<{ status: string; reason: string }, []>(
          "SELECT status, reason FROM graph_trigger_fires WHERE graph_id = 'pipeline-council' ORDER BY window DESC LIMIT 1",
        ).get();
        if (!wakeRow || wakeRow.status !== 'retry-wait' || !wakeRow.reason.startsWith('WATCH frees «Organ tick stale»')) {
          return simWorldFailure(JSON.stringify(wakeRow), 'Expected WATCH wake row for pipeline-council');
        }

        // 2. Woken pipeline-council launches, fails to update last-tick.json, while unrelated judge-butler still runs.
        requestFire(db, 'judge-butler', new Date(nowMs), 'unrelated-check');
        await tickTriggers(db, deps);
        if (!launched.includes('pipeline-council') || !launched.includes('judge-butler')) {
          return simWorldFailure(JSON.stringify(launched), 'Expected both pipeline-council and unrelated judge-butler to launch');
        }
        // Simulate pipeline-council runner dying without writing cos/council/last-tick.json.
        killGraph('pipeline-council');

        // 3. Past pipeline-council's 20m goal_deadline_min + retry backoff, its hold expires automatically without manual release,
        // capacity-council (sharing the council lane) can run, and the stale-tick signal remains visible.
        nowMs += 21 * MINUTE;
        await tickTriggers(db, deps); // attempt 1 expires -> retry-wait (120s backoff)
        nowMs += 3 * MINUTE;
        await tickTriggers(db, deps); // attempt 2 launches
        killGraph('pipeline-council');
        nowMs += 21 * MINUTE;
        await tickTriggers(db, deps); // attempt 2 expires -> exception (no manual release)

        const councilFire = db.query<{ status: string }, []>(
          "SELECT status FROM graph_trigger_fires WHERE graph_id = 'pipeline-council' AND reason LIKE 'WATCH frees%' ORDER BY window DESC LIMIT 1",
        ).get();
        if (!councilFire || councilFire.status !== 'exception') {
          return simWorldFailure(JSON.stringify(councilFire), 'Expected pipeline-council wake to expire to exception automatically');
        }

        requestFire(db, 'capacity-council', new Date(nowMs), 'council-lane-free');
        await tickTriggers(db, deps);
        if (!launched.includes('capacity-council')) {
          return simWorldFailure(JSON.stringify(launched), 'Expected capacity-council to run once pipeline-council hold expired');
        }

        const w2 = runWatch(nowMs);
        ctx.recorder.event('watch-2', { active: w2.result.active });
        if (!w2.result.active.includes(COUNCIL_KEY)) {
          return simWorldFailure(JSON.stringify(w2.result.active), 'Expected Organ tick stale signal to remain visible while last-tick.json is stale');
        }

        // 4. Once pipeline-council refreshes cos/council/last-tick.json, the stale-tick signal clears and the episode closes.
        nowMs += 6 * MINUTE;
        touch(COUNCIL_REF, { at: new Date(nowMs).toISOString(), line: 'recovered meeting' }, nowMs);
        const w3 = runWatch(nowMs);
        ctx.recorder.event('watch-3', { active: w3.result.active });
        if (w3.result.active.includes(COUNCIL_KEY)) {
          return simWorldFailure(JSON.stringify(w3.result.active), 'Expected Organ tick stale to clear after cos/council/last-tick.json refresh');
        }
        const heal3 = readJson<{ episodes: Record<string, { status: string }> }>(
          join(root, 'loop-agents/fed-auditor/catch/heal.json'),
        );
        if (heal3?.episodes[COUNCIL_KEY]?.status !== 'closed') {
          return simWorldFailure(JSON.stringify(heal3?.episodes[COUNCIL_KEY]), 'Expected episode to close after cos/council/last-tick.json refresh');
        }

        ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4 });
        return { ok: true };
      } finally {
        db.close();
      }
    },
  },
];
