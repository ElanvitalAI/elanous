// INSTALL-COUNTS-BROKEN-WORK — Every install records what was running before and after, and how much of it was cut.
// Drives the real rail graph (graphs/ops/rail.yaml) -> railLedgerRun -> railLedgerView --json against fake devices
// in ctx.universeRoot, checking:
//   1. Before-and-after records of running gate-desk jobs, running hand turns (host + start time), and desk dispatch time.
//   2. One normally completed hand turn (HAND-NORMAL) + one switch-killed hand turn (HAND-KILLED) + one nonresponding host (sim-gone).
//   3. `eln rail ledger --json` shows cut=1, killedHands=['HAND-KILLED'], and unknown=1 (with nonresponding host cut=null, never 0).
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { railLedgerRun, railLedgerView } from '../../../cli/rail-ledger-cli.js';
import { runGitCommand } from '../../../git-fs/runner.js';
import { defaultProductionInProcessHandlers } from '../../../graph-runner/in-process-registry.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { fileDeskStore } from '../../..//kit/gate-desk/index.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { liveShell, liveStepDeps, readStepContext, runOpsStep } from '../../../kit/ops-work/step.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { readRailRows } from '../../../kit/stage-ledger/rail.js';
import { decisions, inspectLanding } from '../../../loops/rail-landing.js';
import { recordHandLedgerEvents, recordHostReadinessHeartbeat, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { railCanaryNode } from '../../../worker/rail-canary-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'INSTALL-COUNTS-BROKEN-WORK';
const RUNTIME_ROOT = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: ID,
    title: 'Every install records what was running before and after, and how much of it was cut',
    async run(ctx) {
      const root = ctx.universeRoot;
      mkdirSync(root, { recursive: true });
      const hq = 'sim-hq';
      const gone = 'sim-gone';
      const t0 = Date.UTC(2026, 11, 25, 6, 0, 0) + (ctx.seed % 100) * 1000;
      const iso = (offsetMs: number) => new Date(t0 + offsetMs).toISOString();

      const git = (...args: string[]) => {
        const r = runGitCommand(root, ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args]);
        if (r.status) throw new Error(r.stderr);
        return r.stdout.trim();
      };
      git('init', '-qb', 'main');
      const commit = (content: string) => {
        writeFileSync(join(root, 'runtime.ts'), content);
        git('add', 'runtime.ts');
        git('commit', '-qm', content);
        git('update-ref', 'refs/remotes/origin/main', 'HEAD');
        return git('rev-parse', 'HEAD');
      };
      const base = commit(`base-${ctx.seed}`);
      const sha = commit(`next-${ctx.seed}`);
      let installed = base;

      mkdirSync(join(root, 'land-rail'), { recursive: true });
      writeFileSync(join(root, 'land-rail', 'main-status.json'), JSON.stringify({ status: 'green', head: sha, checkedAt: iso(0) }));
      mkdirSync(join(root, 'loops'), { recursive: true });
      writeFileSync(decisions(root), JSON.stringify({ ...inspectLanding(root, base, sha), decision: 'auto' }) + '\n');

      // Seed desk dispatch time and one running gate-desk job before the install.
      mkdirSync(join(root, 'gate-desk'), { recursive: true });
      writeFileSync(join(root, 'gate-desk', 'last-dispatch.json'), JSON.stringify({ at: iso(-30_000), launched: [], queued: {}, running: 1, room: {}, removed: 0, reaped: [] }));
      const deskStore = fileDeskStore(join(root, 'gate-desk'), () => t0);
      deskStore.write({
        schema: 1,
        key: 'pregate-normal-1',
        kind: 'pregate',
        by: 'TRAIN-MANAGER',
        params: { pr: '101' },
        status: 'running',
        attempt: 1,
        submittedAt: iso(-40_000),
        queuedAt: iso(-35_000),
        startedAt: iso(-30_000),
        updatedAt: iso(-30_000),
        host: hq,
      });

      // Seed two running hand turns on sim-hq before the install: HAND-NORMAL and HAND-KILLED.
      const rlPath = resourceLedgerPath(root);
      recordHandLedgerEvents([
        { event: 'hand-event', at: iso(-25_000), seq: 1, hand: 'HAND-NORMAL', sessionId: 's-normal', turnId: 't-normal', kind: 'session.updated', payload: { host: hq, title: 'Normal Hand' } },
        { event: 'hand-event', at: iso(-20_000), seq: 2, hand: 'HAND-NORMAL', sessionId: 's-normal', turnId: 't-normal', kind: 'turn.started', payload: {} },
        { event: 'hand-event', at: iso(-22_000), seq: 1, hand: 'HAND-KILLED', sessionId: 's-killed', turnId: 't-killed', kind: 'session.updated', payload: { host: hq, title: 'Killed Hand' } },
        { event: 'hand-event', at: iso(-18_000), seq: 2, hand: 'HAND-KILLED', sessionId: 's-killed', turnId: 't-killed', kind: 'turn.started', payload: {} },
      ], rlPath);

      const facts = resolveFacts({
        policy: null,
        hqHost: hq,
        actors: [hq, gone].map(host => ({
          id: `host:${host}`,
          kind: 'host' as const,
          host,
          declaredState: 'on' as const,
          state: 'on' as const,
          reason: null,
          meta: { tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: 'healthy' },
        })),
      });

      const incident = { stateRoot: root, policy: loadIncidentPolicy().policy!, fanout: () => {} };
      let clockOffset = 0;

      const graphResult = await runGraph(join(RUNTIME_ROOT, 'graphs/ops/rail.yaml'), {
        quiet: true,
        deps: {
          root,
          inProcessHandlers: { ...defaultProductionInProcessHandlers(), 'rail-canary': railCanaryNode(root, { facts, incident }) },
          runBash: async (_body, opts) => {
            const env = { ...process.env, ...opts.env, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_SEAT_STATE: join(root, 'seat') };
            const { ctx: stepCtx, doc } = readStepContext(env);
            const step = await runOpsStep(stepCtx, doc, {
              ...liveStepDeps(doc, env),
              raise: () => 'sim',
              shell: async (body, o) => {
                const lines: string[] = [];
                if (body.includes('eln rail ledger')) {
                  railLedgerView({ json: true }, { stateRoot: root, out: line => lines.push(line) });
                  return liveShell('eln() { echo "$SIM_LEDGER"; }\n' + body, { ...o, env: { ...o.env, SIM_LEDGER: lines.join('\n') } });
                }
                const rc = o.env.OPS_NODE !== 'install'
                  ? 0
                  : await railLedgerRun([], {
                    stateRoot: root,
                    host: hq,
                    now: () => new Date(t0 + (clockOffset += 1000)),
                    out: line => lines.push(line),
                    err: () => {},
                    installedCommit: () => installed,
                    env: { OPS_GRAPH: 'rail', ELANOUS_ACTOR: 'graph:rail' },
                    railAllowed: () => true,
                    readWorldFacts: () => facts,
                    observeHostFailure: () => {},
                    raiseIncident: () => 'sim',
                    installHost: async ({ host, sha: target }) => {
                      if (host === gone) {
                        return { ok: false, installedSha: null, transportRc: 255, detail: 'ssh timed out' };
                      }
                      const switchAt = iso(60_000);
                      // During install: HAND-NORMAL completes normally; HAND-KILLED is killed by the switch; job-running-1 completes normally.
                      recordHandLedgerEvents([
                        { event: 'hand-event', at: iso(65_000), seq: 3, hand: 'HAND-NORMAL', sessionId: 's-normal', turnId: 't-normal', kind: 'turn.terminal', payload: { status: 'completed', disposition: 'reusable' } },
                        { event: 'hand-event', at: iso(70_000), seq: 3, hand: 'HAND-KILLED', sessionId: 's-killed', turnId: 't-killed', kind: 'turn.terminal', payload: { status: 'interrupted', disposition: 'broken' } },
                      ], rlPath);
                      const job = deskStore.read('pregate-normal-1')!;
                      deskStore.write({ ...job, status: 'done', endedAt: iso(68_000), updatedAt: iso(68_000), result: { rc: 0 } });
                      // Next heartbeat for sim-hq arrives after the build switch.
                      recordHostReadinessHeartbeat({
                        host: hq,
                        at: iso(80_000),
                        sshAvailable: true,
                        maintenance: false,
                        gateProtected: false,
                        tools: { bun: true, repoGit: true },
                      }, rlPath);
                      installed = target;
                      clockOffset = 90_000;
                      return { ok: true, installedSha: target, screenSha: target, switchAt };
                    },
                  }, { worldHosts: true, railDir: join(root, 'rail'), pinRepo: root, hosts: `${hq} ${gone}`, rollbackOnFail: true });
                return { rc, stdout: lines.join('\n') + '\n', stderr: '', timedOut: false };
              },
            });
            return { stdout: JSON.stringify(step), stderr: '', exitCode: 0 };
          },
        },
      });

      const railRows = readRailRows(root);
      const beforeRow = railRows.find(r => r.phase === 'event' && (r.meta?.installWork as { phase?: string } | undefined)?.phase === 'before');
      const afterRow = railRows.find(r => r.phase === 'event' && (r.meta?.installWork as { phase?: string } | undefined)?.phase === 'after');
      assert(beforeRow, 'expected before installWork record in rail.jsonl');
      assert(afterRow, 'expected after installWork record in rail.jsonl');
      const beforeSnap = beforeRow.meta!.installWork as { deskDispatchAt: string | null; runningJobs: unknown[]; runningHandTurns: Array<{ hand: string; host: string; startedAt: string }> };
      assert.equal(beforeSnap.deskDispatchAt, iso(-30_000));
      assert.equal(beforeSnap.runningJobs.length, 1);
      assert.equal(beforeSnap.runningHandTurns.length, 2);
      assert.deepEqual(beforeSnap.runningHandTurns.map(t => ({ hand: t.hand, host: t.host })).sort((a, b) => a.hand.localeCompare(b.hand)), [
        { hand: 'HAND-KILLED', host: hq },
        { hand: 'HAND-NORMAL', host: hq },
      ]);

      const jsonLines: string[] = [];
      const viewRc = railLedgerView({ json: true }, { stateRoot: root, out: l => jsonLines.push(l) });
      assert.equal(viewRc, 0);
      const ledgerJson = JSON.parse(jsonLines.join('\n')) as {
        lastByKind?: { rail?: { brokenWork?: { cut: number | null; unknown: number; killedHands: string[]; byHost: Array<{ host: string; status: string; cut: number | null }> } } };
        brokenWork?: Array<{ cut: number | null; unknown: number; killedHands: string[] }>;
      };

      const bw = ledgerJson.lastByKind?.rail?.brokenWork;
      if (!bw) {
        return simWorldFailure('missing brokenWork in eln rail ledger --json', 'brokenWork comparison missing from rail ledger JSON');
      }
      assert.equal(bw.cut, 1);
      assert.deepEqual(bw.killedHands, ['HAND-KILLED']);
      assert.equal(bw.unknown, 1);
      const goneRow = bw.byHost.find(h => h.host === gone);
      assert.equal(goneRow?.status, 'unknown');
      assert.equal(goneRow?.cut, null);

      ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 1 });
      ctx.recorder.event('broken-work', { graphStatus: graphResult.status, cut: bw.cut, unknown: bw.unknown, killedHands: bw.killedHands });
      return { ok: true };
    },
  },
];
