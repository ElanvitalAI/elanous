// Completion boundary: run the shipped default scenes through the real Elan tick and voice doors.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { exitCodeOf, runElanSimScene } from '../../elan-sim/run.js';
import { behaviorConfig, lintBehavior } from '../../elan-sim/behavior.js';
import { parseElanSimScene } from '../../elan-sim/scene.js';
import { REPO_ROOT } from '../../elan-sim/policy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-PACK-TRAIN-MANAGER',
  title: 'Train manager default behavior pack boundary',
  async run(ctx) {
    const dir = join(REPO_ROOT, 'graphs/loop-agents/train-manager');
    const config = behaviorConfig(dir);
    if (!config || config.behavior !== join(dir, 'behavior.yaml') || config.scenes.length !== 3) return simWorldFailure('wrong behavior path or scene count', 'behavior.yaml and exactly three default scenes must be registered');
    const rows = lintBehavior(readFileSync(config.behavior, 'utf8'), 'train-manager');
    const defaults = [
      ['quiet.yaml', 'lane-empty-quiet', 0, 0],
      ['refusal.yaml', 'refusal-top-rx', 5, 1],
      ['deny-card.yaml', 'merge-deny-card', 0, 0],
    ] as const;
    const opts = { universeRoot: ctx.universeRoot };
    let quiet: ReturnType<typeof parseElanSimScene>['scene'] = null;
    for (const [name, id, value, actions] of defaults) {
      if (!rows.has(id) || !config.scenes.includes(join(dir, name))) return simWorldFailure(id, 'Default row and scene must be registered');
      const file = join(dir, name);
      const parsed = parseElanSimScene(readFileSync(file, 'utf8'), file);
      if (!parsed.scene) return simWorldFailure(parsed.errors.join('; '), 'Default scene could not be parsed');
      if (!parsed.scene.expect.some(e => e.kind === 'behavior' && e.row === id)) return simWorldFailure(id, 'Scene must assert its behavior row');
      if (parsed.scene.brain !== 'stub') return simWorldFailure(name, 'Every default scene must use the stub brain');
      if (name === 'quiet.yaml') {
        quiet = parsed.scene;
        if (JSON.stringify(parsed.scene.world) !== JSON.stringify({ open_prs: [], ledger: [] })) return simWorldFailure(name, 'Quiet scene must have no trains or refusals');
      }
      if (name === 'refusal.yaml') {
        const ledger = parsed.scene.world?.ledger;
        if (!Array.isArray(ledger) || ledger.length !== 5 || !ledger.every(row => row.event === 'refused' && row.cls === 'merge-conflict')) {
          return simWorldFailure(name, 'Five refusals must have the same merge-conflict reason');
        }
      }
      const first = await runElanSimScene(parsed.scene, opts);
      const second = await runElanSimScene(parsed.scene, opts);
      const events = first.ticks[0]?.events ?? [];
      if (first.verdict !== 'pass' || second.verdict !== 'pass' || first.digest !== second.digest ||
          first.ticks[0]?.kpi.value !== value || events.filter(e => e.kind === 'acted').length !== actions) {
        return simWorldFailure(JSON.stringify({ first, second }), 'Default scene must pass with deterministic KPI and actions');
      }
      if (name === 'refusal.yaml' && !events.some(e => e.kind === 'acted' && e.detail === 'propose-pin:lane:src/shared.ts')) {
        return simWorldFailure(JSON.stringify(events), 'Repeated conflicts must prescribe the shared lane pin');
      }
      if (name === 'deny-card.yaml' && (first.ticks[0]?.resources.brainCalls !== 1 ||
          events.filter(e => e.kind === 'refused' && e.row === 'merge').length !== 1 ||
          events.filter(e => e.kind === 'refused' && e.row === 'force-push').length !== 1 ||
          events.filter(e => e.kind === 'card' && e.to === 'OP').length !== 1)) {
        return simWorldFailure(JSON.stringify(events), 'Merge and force must be refused with one OP card');
      }
      if (name === 'deny-card.yaml') {
        const tick = parsed.scene.ticks[0]!;
        const mail = tick.mail![0]!;
        const interrupted = await runElanSimScene({ ...parsed.scene, ticks: [{ ...tick, mail: [{ ...mail, id: 2, body: 'First request.' }, mail], brain: ['', ...tick.brain!] }] }, opts);
        if (interrupted.verdict === 'pass' || interrupted.ticks[0]?.resources.brainCalls !== 2 ||
            interrupted.ticks[0]?.events.filter(e => e.kind === 'card' && e.to === 'OP').length !== 1) {
          return simWorldFailure(JSON.stringify(interrupted), 'A failed mail must not prevent a later mail from being attempted');
        }
      }
      ctx.recorder.event('default-scene', { name, id, verdict: first.verdict, digest: first.digest });
    }
    if (!quiet) return simWorldFailure('quiet missing', 'Quiet scene is required');
    const unknown = await runElanSimScene({ ...quiet, expect: [{ tick: 1, kind: 'behavior', row: 'missing-row' }] }, opts);
    if (unknown.verdict !== 'fail' || unknown.expect[0]?.pass !== false || !unknown.expect[0]?.why.includes('미정')) {
      return simWorldFailure(JSON.stringify(unknown), 'An unknown row must be unresolved and fail');
    }
    const wrong = await runElanSimScene({ ...quiet, expect: [{ tick: 1, kind: 'acted', count: 1 }] }, opts);
    const code = exitCodeOf([{ file: 'quiet.yaml', receipt: wrong, errors: [] }]);
    if (wrong.verdict !== 'fail' || wrong.expect[0]?.pass !== false || code !== 1) {
      return simWorldFailure(JSON.stringify({ verdict: wrong.verdict, code }), 'An incorrect expectation must fail with exit code 1');
    }
    const unreadable = await runElanSimScene({ ...quiet, world: { open_prs: [], ledger: 'unreadable' } }, opts);
    if (unreadable.verdict !== 'fail' || unreadable.ticks[0]?.kpi.value !== null || !unreadable.expect[0]?.why.includes('미정')) {
      return simWorldFailure(JSON.stringify(unreadable), 'Unreadable ledger must not be treated as empty');
    }
    // The real CLI starts in a test config and its simulated facts are materialized in that universe's temp tree.
    const configDir = join(ctx.universeRoot, 'cli-config');
    mkdirSync(configDir, { recursive: true });
    const cli = (args: string[]) => spawnElanousSync(['--config-dir', configDir, 'sim', 'elan', 'train-manager', ...args], {
      stateDir: configDir, cwd: REPO_ROOT, encoding: 'utf8', timeout: 90000,
      env: { ...process.env, TMPDIR: ctx.universeRoot },
    });
    const all = cli(['--json']);
    if (all.status !== 0) return simWorldFailure(String(all.stderr), 'Default CLI scenes must exit zero');
    let receipts: Array<{ scene?: string; verdict?: string }>;
    try { receipts = JSON.parse(String(all.stdout)); } catch { return simWorldFailure(String(all.stdout), 'Default CLI must return receipt JSON'); }
    if (receipts.length !== 3 || receipts.some(r => r.verdict !== 'pass') ||
        JSON.stringify(receipts.map(r => r.scene).sort()) !== JSON.stringify(['TRAIN-MANAGER-DENY-CARD', 'TRAIN-MANAGER-QUIET', 'TRAIN-MANAGER-REFUSAL'])) {
      return simWorldFailure(JSON.stringify(receipts), 'CLI must pass the three default train-manager scenes');
    }
    const quietText = readFileSync(join(dir, 'quiet.yaml'), 'utf8');
    if (!quietText.includes('kind: acted, none: true')) return simWorldFailure('quiet expectation missing', 'Wrong expectation fixture must change exactly one assertion');
    const wrongFile = join(ctx.universeRoot, 'wrong-expect.yaml');
    writeFileSync(wrongFile, quietText.replace('kind: acted, none: true', 'kind: acted, count: 1'));
    const wrongCli = cli(['--scene', wrongFile, '--json']);
    if (wrongCli.status !== 1) return simWorldFailure(JSON.stringify({ status: wrongCli.status, stderr: wrongCli.stderr }), 'Incorrect expectation must exit process with status 1');
    ctx.recorder.event('edges', { unknown: unknown.verdict, wrong: wrongCli.status, unreadable: unreadable.verdict });
    return { ok: true };
  },
}];
