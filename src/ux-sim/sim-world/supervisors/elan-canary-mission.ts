// LAND-REPAIR-65033 investigation: origin/main implements the daily writer in
// src/kit/elan-canary/daily.ts, outside this PR's allowed change scope.
// Checked graphs/triggers/elan-canary-mission.yaml and the existing daily and
// promise-kept scenes. At 37f8236a8bb1, elan-canary-mission.test.ts reported
// 3 pass / 0 fail. The PR body and pregate refusal were not accessible here;
// this record does not establish that C1 is satisfied or repair the product.
// Synthetic organ events enter startElan, then the same daily writer used by the cron.
// Process lifecycle edges are n/a: this slice adds no process spawning or reaping.
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runDailyCanary, loadCanaryPolicy, readDailyCanary } from '../../../kit/elan-canary/daily.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { resetElanWorldCache, startElan } from '../../../loop-agent/v5/elan-life.js';
import { minimalWorld } from '../../../loop-agent/v5/world.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet, loadWorkerFleetPolicy, type FleetDriver } from '../../../worker/fleet.js';
import { insideGitCheckout, type openTemplateElan } from '../../../loop-agent/v5/elan-template-run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { goalHolds, readTriggerDecl } from '../../../loops/trigger-registry.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-M5-ELAN-CANARY-MISSION-PROOF',
  title: 'Daily mission rows measure completion and hint-free completion without resampling failures',
  async run(ctx) {
    const source = resolve(import.meta.dir, '../../../..');
    const repo = join(ctx.universeRoot, 'hq-repo');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => {
      const r = Bun.spawnSync(['git', '-C', repo, ...args], { stdout: 'pipe', stderr: 'pipe' });
      if (r.exitCode !== 0) throw new Error(new TextDecoder().decode(r.stderr));
    };
    git('init', '-q');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-qm', 'fixture');
    const compiled = lintAgentDir(join(source, 'graphs/loop-agents/_templates/mission'), { triggersDir: join(source, 'graphs/triggers') }).compiled;
    if (!compiled) throw new Error('Mission template did not compile');
    const policy = loadCanaryPolicy();
    const root = join(ctx.universeRoot, 'daily');
    let day = 1, opens = 0;
    const open: typeof openTemplateElan = async (template, req, options) => {
      if (!options?.cwd || options.cwd === repo || !insideGitCheckout(options.cwd)) throw new Error('Canary did not create a checkout');
      opens++;
      if (template !== policy.template || Object.keys(req).sort().join(',') !== 'doneWhen,goal,owner') throw new Error('Unexpected mission hints');
      resetElanWorldCache();
      const dir = join(ctx.universeRoot, `organ-${day}`);
      mkdirSync(dir, { recursive: true });
      let clock = Date.parse('2026-12-21T00:00:00Z');
      const now = () => new Date(clock);
      const store = new WorkerRegistryStore(join(dir, 'workers.sqlite'), now);
      const driver = (id: string): FleetDriver => ({ id,
        async spawn(_input, _params, emit) {
          setTimeout(() => emit({ kind: 'result', ok: day !== 3, summary: day === 3 ? 'failed' : 'evidence: done' }), 0);
          return { ref: `${id}-1`, registryId: `organ:${id}-1`, adopt: false };
        },
        async steer() { return 'steered'; }, async collect() { return {}; }, async stop() { return 'stopped'; },
      });
      const fleet = createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: ['subagent', 'hand', 'child-harness', 'ta'].map(driver) });
      const world = () => ({ ...minimalWorld({ stateRoot: join(dir, 'state'), localOrgan: 'subagent', cwd: options.cwd!, universe: 'sim', envKeep: [] }), name: 'fixture-world', minimal: false,
        host: { hostname: 'fixture-host', totalRamMb: 65_536, freeRamMb: 65_536, cpus: 16, load1: 0 },
        locations: { shell: 'fixture-shell', window: 'fixture-window' }, area: { repo: 'world-repo', host: 'world-host' } });
      const handle = await startElan(req, { template: compiled, fleet, worldGuide: async () => world(), minimalWorld: world,
        memoryPort: () => null, secrets: () => null, skills: () => null, env: {}, now,
        sleep: async ms => { clock += ms; await new Promise(r => setTimeout(r, 1)); }, log: () => {}, holder: `sample-${day}` });
      if ('refused' in handle) { store.close(); return handle; }
      if (day === 2) await handle.note('retry after 500');
      return { handle, close: () => store.close() };
    };
    const now = () => new Date(`2026-12-${String(day).padStart(2, '0')}T23:59:59Z`);
    const sample = () => runDailyCanary({ stateRoot: root, open, now, repo: () => repo });
    const [clean, inFlight] = await Promise.all([sample(), sample()]);
    const duplicate = await sample();
    day = 2; const assisted = await sample();
    day = 3; const failed = await sample();
    const failedAgain = await sample();
    day = 4;
    const refused = await runDailyCanary({ stateRoot: root, now, repo: () => repo, open: async () => ({ refused: 'No organ capacity' }) });
    day = 5;
    const missing = await runDailyCanary({ stateRoot: root, now, repo: () => repo, open: async (...args) => {
      const o = await open(...args);
      if ('refused' in o) return o;
      return { ...o, handle: { ...o.handle, done: o.handle.done.then(r => ({ ...r, hints: undefined })) } };
    } });
    day = 6;
    // the trigger's folder is an installed package; the body needs the repo to branch from, a bare one included
    const bare = join(root, 'hq', 'repo.git');
    const clone = Bun.spawnSync(['git', 'clone', '--bare', repo, bare], { stdout: 'pipe', stderr: 'pipe' });
    if (clone.exitCode !== 0) throw new Error(new TextDecoder().decode(clone.stderr));
    let askedIn: string | undefined;
    await runDailyCanary({ stateRoot: root, now, repo: () => bare, open: async (_template, _req, o) => { askedIn = o?.cwd; return { refused: 'recorded' }; } });
    day = 7;
    let openedWithoutRepo = false;
    const unavailable = await runDailyCanary({ stateRoot: root, now, repo: () => null, open: async () => { openedWithoutRepo = true; return { refused: 'unexpected' }; } });
    day = 8;
    const unborn = join(ctx.universeRoot, 'unborn');
    mkdirSync(unborn, { recursive: true });
    const init = Bun.spawnSync(['git', 'init', '-q', unborn], { stdout: 'pipe', stderr: 'pipe' });
    if (init.exitCode !== 0) throw new Error(new TextDecoder().decode(init.stderr));
    const noCommit = await runDailyCanary({ stateRoot: root, now, repo: () => unborn, open: async () => { throw new Error('must not open'); } });
    const saved = readDailyCanary(root);
    const checks = [
      inFlight.status === 'running' && inFlight.completionRate === null,
      clean.completionRate === 1 && clean.hintFreeCompletionRate === 1 && clean.hints === 0,
      assisted.completionRate === 1 && assisted.hintFreeCompletionRate === 0 && assisted.hints! > 0,
      failed.completionRate === 0 && failed.hintFreeCompletionRate === 0,
      JSON.stringify(duplicate) === JSON.stringify(clean) && JSON.stringify(failedAgain) === JSON.stringify(failed) && opens === 4,
      refused.status === 'failed' && refused.completionRate === 0 && refused.reason === 'No organ capacity',
      missing.completionRate === 1 && missing.hints === null && missing.hintFreeCompletionRate === 0,
      !!askedIn && askedIn !== bare && insideGitCheckout(bare),
      clean.status === 'done' && typeof clean.runId === 'string' && clean.runId.length > 0,
      !openedWithoutRepo && unavailable.status === 'failed' && unavailable.runId === null && unavailable.completionRate === null && unavailable.hintFreeCompletionRate === null && unavailable.reason === 'Headquarters repository unavailable; sample not measured',
      noCommit.status === 'failed' && noCommit.runId === null && noCommit.completionRate === null && noCommit.reason.startsWith('Headquarters repository unavailable; sample not measured:'),
      saved.length === 8 && saved.every(r => r.finishedAt !== null) && saved[2].status === 'failed',
    ];
    const decl = readTriggerDecl('graphs/triggers/elan-canary-mission.yaml', source);
    const goalChecks: [string, boolean, boolean][] = [
      ['completed UTC day', true, goalHolds(decl, '2026-12-01T07:20:00Z', { stateRoot: root, seatState: root }).ok],
      ['failed UTC day', false, goalHolds(decl, '2026-12-03T07:20:00Z', { stateRoot: root, seatState: root }).ok],
      ['missing UTC day', false, goalHolds(decl, '2026-12-09T07:20:00Z', { stateRoot: root, seatState: root }).ok],
      ['live mode', true, clean.mode === 'live'],
    ];
    const goalMismatches = goalChecks.filter(([, expected, observed]) => expected !== observed);
    if (goalMismatches.length) {
      const message = goalMismatches.map(([name, expected, observed]) => `${name}: expected ${expected}, observed ${observed}`).join('; ');
      return simWorldFailure(message, message);
    }
    const failedRow = saved.find(r => r.day === '2026-12-03');
    checks.push(typeof failed.runId === 'string' && failed.runId.length > 0 && failedRow?.runId === failed.runId);
    const failedChecks: [string, unknown, unknown][] = [
      ['saved failed run id', failed.runId, failedRow?.runId ?? null],
      ['saved failed status', 'failed', failedRow?.status ?? null],
      ['saved failed completion rate', 0, failedRow?.completionRate ?? null],
      ['saved failed hint-free completion rate', 0, failedRow?.hintFreeCompletionRate ?? null],
    ];
    const failedMismatches = failedChecks.filter(([, expected, observed]) => expected !== observed);
    ctx.recorder.event('canary.daily.proof', { checks, rows: saved, failedChecks });
    if (failedMismatches.length) {
      return simWorldFailure('Saved failed mission: ' + failedMismatches.map(([name, expected, observed]) => `${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`).join('; '), JSON.stringify(failedChecks));
    }
    return checks.every(Boolean) ? { ok: true } : { ok: false, reason: 'Daily canary invariant failed', diff: JSON.stringify({ checks, rows: saved }) };
  },
}];
