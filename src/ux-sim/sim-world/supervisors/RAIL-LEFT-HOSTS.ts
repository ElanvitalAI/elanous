// RAIL-LEFT-HOSTS: an install where one or a minority of remote hosts disconnect must not block HQ's later steps
// (canary, trigger-register, ledger-rc, update-all, els-restart), and the left-behind hosts stay in the rail ledger
// so the next install can pick them up.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { railLedgerRun, railLedgerView } from '../../../cli/rail-ledger-cli.js';
import { runGitCommand } from '../../../git-fs/runner.js';
import { defaultProductionInProcessHandlers } from '../../../graph-runner/in-process-registry.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { liveShell, liveStepDeps, readStepContext, runOpsStep } from '../../../kit/ops-work/step.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { hqInstalled, projectRail, RAIL_PARTIAL_RC, readRailRows } from '../../../kit/stage-ledger/rail.js';
import { decisions, inspectLanding } from '../../../loops/rail-landing.js';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import { railCanaryNode } from '../../../worker/rail-canary-nodes.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const ID = 'RAIL-LEFT-HOSTS';
const RUNTIME_ROOT = resolve(import.meta.dir, '../../../..');
const HQ_LATER_STEPS = ['canary', 'canary-verify', 'trigger-register', 'ledger-rc', 'update-all', 'els-restart'] as const;

function writeMainCheck(root: string, status: 'green' | 'red', head: string): void {
  mkdirSync(join(root, 'land-rail'), { recursive: true });
  writeFileSync(
    join(root, 'land-rail', 'main-status.json'),
    JSON.stringify({ status, head, checkedAt: new Date().toISOString() }),
  );
}

function setupWorld(root: string, hostNames: readonly string[], seed: number) {
  mkdirSync(root, { recursive: true });
  const hq = hostNames[0]!;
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
  const base = commit(`base-${seed}`);
  const sha = commit(`next-${seed}`);
  let installed = base;
  writeMainCheck(root, 'green', sha);
  mkdirSync(join(root, 'loops'), { recursive: true });
  writeFileSync(decisions(root), JSON.stringify({ ...inspectLanding(root, base, sha), decision: 'auto' }) + '\n');

  const facts = resolveFacts({
    policy: null,
    hqHost: hq,
    actors: hostNames.map(host => ({
      id: `host:${host}`,
      kind: 'host' as const,
      host,
      declaredState: 'on' as const,
      state: 'on' as const,
      reason: null,
      meta: { tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: 'healthy' },
    })),
  });

  const calls: string[] = [];
  const incident = { stateRoot: root, policy: loadIncidentPolicy().policy!, fanout: () => {} };

  const run = (failing: readonly string[]) => runGraph(join(RUNTIME_ROOT, 'graphs/ops/rail.yaml'), {
    quiet: true,
    deps: {
      root,
      inProcessHandlers: { ...defaultProductionInProcessHandlers(), 'rail-canary': railCanaryNode(root, { facts, incident }) },
      runBash: async (_body, opts) => {
        const env = { ...process.env, ...opts.env, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_SEAT_STATE: join(root, 'seat') };
        const { ctx, doc } = readStepContext(env);
        const step = await runOpsStep(ctx, doc, {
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
                out: line => lines.push(line),
                err: () => {},
                installedCommit: () => installed,
                env: { OPS_GRAPH: 'rail', ELANOUS_ACTOR: 'graph:rail' },
                railAllowed: () => true,
                readWorldFacts: () => facts,
                observeHostFailure: () => {},
                raiseIncident: () => 'sim',
                installHost: async call => {
                  calls.push(call.host);
                  if (failing.includes(call.host)) {
                    return { ok: false, installedSha: null, detail: 'self-update failed (255)', transportRc: 255 };
                  }
                  if (call.host === hq) installed = call.sha;
                  return { ok: true, installedSha: call.sha };
                },
              }, { worldHosts: true, railDir: join(root, 'rail'), pinRepo: root });
            return { rc, stdout: lines.join('\n'), stderr: '', timedOut: false };
          },
        });
        return { stdout: JSON.stringify(step), stderr: '', exitCode: 0 };
      },
    },
  });

  const canaries = () => {
    const db = canaryLedger(root);
    try { return db.query('SELECT installSha FROM events').values().flat() as string[]; }
    finally { db.close(); }
  };

  const lastLedgerEntry = () => projectRail(readRailRows(root)).lastByKind.rail ?? null;

  return {
    root,
    hq,
    sha,
    calls,
    run,
    canaries,
    lastLedgerEntry,
    locked: () => existsSync(join(root, 'ops-graphs/locks/rail')),
  };
}

async function verifyPartialRail(
  ctx: SimWorldScenarioContext,
  label: string,
  hostNames: readonly string[],
  failingHosts: readonly string[],
): Promise<{ ok: true } | { ok: false; diff: string }> {
  const s = setupWorld(join(ctx.universeRoot, label), hostNames, ctx.seed);
  const first = await s.run(failingHosts);
  const missingSteps = HQ_LATER_STEPS.filter(step => !first.path.includes(step));
  if (missingSteps.length) {
    return { ok: false, diff: `${label}: expected all HQ later steps ${HQ_LATER_STEPS.join(',')}, observed path=${first.path.join('->')} (missing=${missingSteps.join(',')})` };
  }
  const canaries = s.canaries();
  if (canaries.length !== 1 || canaries[0] !== s.sha) {
    return { ok: false, diff: `${label}: expected canary [${s.sha}], got ${JSON.stringify(canaries)}` };
  }
  if (first.path.includes('done-mark') || first.status !== 'failed' || s.locked()) {
    return { ok: false, diff: `${label}: expected failed partial rail with unlocked lock, got status=${first.status} path=${first.path.join('->')} locked=${s.locked()}` };
  }

  const entryAfterFirst = s.lastLedgerEntry();
  if (!entryAfterFirst || entryAfterFirst.rc !== RAIL_PARTIAL_RC || !hqInstalled(entryAfterFirst)) {
    return { ok: false, diff: `${label}: expected ledger entry with rc=${RAIL_PARTIAL_RC} and hqInstalled=true, got ${JSON.stringify(entryAfterFirst)}` };
  }
  const recordedFailed = (entryAfterFirst.failedHosts ?? []).map(h => h.host).sort();
  const recordedIsolated = (entryAfterFirst.isolatedHosts ?? []).map(h => h.host).sort();
  const expectedLeft = [...failingHosts].sort();
  if (JSON.stringify(recordedFailed) !== JSON.stringify(expectedLeft) || JSON.stringify(recordedIsolated) !== JSON.stringify(expectedLeft)) {
    return { ok: false, diff: `${label}: expected left hosts ${JSON.stringify(expectedLeft)} in ledger, got failedHosts=${JSON.stringify(recordedFailed)} isolatedHosts=${JSON.stringify(recordedIsolated)}` };
  }

  // Next install picks up the left-behind hosts and completes the rail.
  s.calls.length = 0;
  const second = await s.run([]);
  const missedOnRetry = failingHosts.filter(h => !s.calls.includes(h));
  if (missedOnRetry.length || second.status !== 'done' || !second.path.includes('done-mark')) {
    return { ok: false, diff: `${label}: expected retry hosts ${failingHosts.join(',')} with status=done and done-mark, observed missed=${missedOnRetry.join(',')} status=${second.status} path=${second.path.join('->')}` };
  }
  const entryAfterSecond = s.lastLedgerEntry();
  if (!entryAfterSecond || entryAfterSecond.rc !== 0) {
    return { ok: false, diff: `${label}: expected final ledger rc=0, got ${JSON.stringify(entryAfterSecond)}` };
  }

  ctx.recorder.event(`rail-left-hosts-${label}`, {
    totalHosts: hostNames.length,
    leftHosts: failingHosts.length,
    firstRc: entryAfterFirst.rc,
    secondRc: entryAfterSecond.rc,
  });
  return { ok: true };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  // A scene-only seam lets the reporting contract inject case failures through this entry point.
  const verify = (ctx as SimWorldScenarioContext & { verifyPartialRail?: typeof verifyPartialRail }).verifyPartialRail ?? verifyPartialRail;
  // C1: 1 disconnected server in a multi-host install — HQ later steps all run and left host stays in ledger.
  const c1 = await verify(ctx, 'c1', [`hq-${ctx.seed}`, 'left-1', 'ok-1', 'ok-2'], ['left-1']);

  // E1: 3 unresponsive servers out of 10 total — HQ canary and els-restart run without stopping, and left hosts stay in ledger for the next install.
  const e1Hosts = [`hq-${ctx.seed}`, 'ok-1', 'ok-2', 'ok-3', 'ok-4', 'ok-5', 'ok-6', 'left-1', 'left-2', 'left-3'];
  const e1 = await verify(ctx, 'e1', e1Hosts, ['left-1', 'left-2', 'left-3']);
  const failures = [c1, e1].flatMap(result => result.ok ? [] : [result.diff.replace(/[\r\n]+/g, ' ')]);
  if (failures.length) return simWorldFailure(failures.join(' | '));

  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'Disconnected or unresponsive minority hosts do not block HQ later steps (canary, els-restart) and stay in the rail ledger for the next install',
  run,
}];
