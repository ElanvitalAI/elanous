import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { mkdirSync, rmSync } from 'node:fs';
import { Command } from 'commander';
import { runGraph } from '../../../graph-runner/runner.js';
import { defaultProductionInProcessHandlers } from '../../../graph-runner/in-process-registry.js';
import { railLedgerRun, railLedgerView, registerRailLedgerCommand } from '../../../cli/rail-ledger-cli.js';
import { loadOpsWorkPolicy, readOpsHeader } from '../../../kit/ops-work/index.js';
import { liveShell, readStepContext, runOpsStep } from '../../../kit/ops-work/step.js';
import { railCanaryNode } from '../../../worker/rail-canary-nodes.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import { capsule, type CapsuleDevice } from '../fleet/capsule-e2e-chain.js';
import { git } from '../fleet/spot-edge-conductor.js';
import { mainCheck, scene as landingScene } from '../supervisors/rail-landing-scene-fixture.js';
import { landingPolicy } from '../../../loops/rail-landing-policy.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import type { CanaryHost } from '../../../worker/fleet-canary.js';
import { canaryScene } from '../fleet/fleet-canary-after-rail.js';
import type { SimWorldScenario } from '../types.js';

const runtime = resolve(import.meta.dir, '../../../..');

async function realEntrance(root: string) {
  mkdirSync(root, { recursive: true });
  const devices: CapsuleDevice[] = [];
  for (const _ of [0, 1, 2]) await capsule(root, 'implement', 'bash', '', {
    spot: true, origin: devices[0]?.origin, ready: d => devices.push(d),
  });
  const installed = git(devices[0]!.hq, ['rev-parse', 'HEAD']).trim();
  git(devices[0]!.hq, ['commit', '--allow-empty', '-qm', 'new operations build']);
  git(devices[0]!.hq, ['push', 'origin', 'main']);
  const sha = git(devices[0]!.hq, ['rev-parse', 'HEAD']).trim();
  mainCheck(root, 'green', sha);
  const hosts = devices.map(({ host }, priority) => ({ host, preemptible: true, source: 'ledger' as const,
    roles: ['hand' as const], readiness: { verdict: 'ready' as const, failed: [], passed: ['base', 'work_tree', 'git_identity', 'eln_version', 'gh', 'codex'], at: new Date().toISOString() },
    hq: false, paid: false, paidApproved: false, health: 'healthy' as const, priority, ncpu: 8, note: null }));
  const facts = { ...resourceFacts({ ledgerPath: join(root, 'world'), policyFile: join(root, 'policy') }), hosts };
  const device = (host: string): CanaryHost => {
    const d = devices.find(v => v.host === host)!;
    git(d.hq, ['config', 'user.name', 'SimKit']);
    git(d.hq, ['config', 'user.email', 'sim@example.invalid']);
    let branch = '';
    return { repo: d.hq, seams: { ...d.seams, readPr: () => ({ state: 'OPEN', branch,
      head: git(d.origin, ['rev-parse', branch]).trim(), base: sha, crossRepository: false }) },
      gh(args) {
        if (args[1] === 'list') return '';
        if (args[1] === 'create') { branch = args[args.indexOf('--head') + 1]!; return 'https://sim.invalid/pull/' + (devices.indexOf(d) + 1); }
        assert.equal(args[1], 'close');
        return '';
      } };
  };
  const observing: Promise<void>[] = [];
  const ports = { facts, device, sleep: async () => {}, observed: (done: Promise<void>) => { observing.push(done); },
    incident: { stateRoot: root, policy: loadIncidentPolicy().policy!, fanout: () => {} } };
  const seatState = join(root, 'seat');
  mkdirSync(seatState, { recursive: true });
  const repo = join(root, 'repo.git');
  git(root, ['clone', '-q', devices[0]!.origin, repo]);
  const run = await runGraph(join(runtime, 'graphs/ops/rail.yaml'), { quiet: true, deps: {
    root, inProcessHandlers: { ...defaultProductionInProcessHandlers(), 'rail-canary': railCanaryNode(root, ports) },
    runBash: async (_body, opts) => {
      const env = { ...process.env, ...opts.env };
      const { ctx, doc } = readStepContext(env);
      const step = await runOpsStep(ctx, doc, { env, policy: loadOpsWorkPolicy(), header: readOpsHeader(doc).header,
        vars: { stateRoot: root, seatState, runtime }, now: () => new Date(),
        shell: async (body, options) => {
          if (options.env.OPS_NODE === 'fetch') return liveShell(body, options);
          if (options.env.OPS_NODE === 'install') {
            // Expand the real graph command, then route its actual arguments through Commander.
            const expanded = await liveShell('eln() { jq -n --args -- \'{env: env, args: $ARGS.positional}\' "$@"; }\n' + body, options);
            assert.equal(expanded.rc, 0, expanded.stderr);
            const call = JSON.parse(expanded.stdout) as { env: NodeJS.ProcessEnv; args: string[] };
            const program = new Command().exitOverride();
            registerRailLedgerCommand(program);
            const command = program.commands[0]!.commands.find(c => c.name() === 'run')!;
            const lines: string[] = [], errors: string[] = [];
            let rc = 2;
            command.action(async (argv, parsed) => { rc = await railLedgerRun(argv, { stateRoot: root, host: 'controller', env: call.env,
              out: line => lines.push(line), err: line => errors.push(line), railAllowed: () => true,
              readWorldFacts: () => facts, installedCommit: () => installed, releaseStep: async () => null,
              installHost: async c => ({ ok: true, installedSha: c.sha, screenSha: c.sha }) }, parsed); });
            await program.parseAsync(call.args, { from: 'user' });
            return { rc, stdout: lines.join('\n'), stderr: errors.join('\n'), timedOut: false };
          }
          if (options.env.OPS_NODE === 'ledger-rc' || options.env.OPS_NODE === 'all-hosts') {
            const lines: string[] = [];
            railLedgerView({ json: true }, { stateRoot: root, out: line => lines.push(line) });
            return liveShell('eln() { printf \'%s\\n\' "$SIM_LEDGER"; }\n' + body,
              { ...options, env: { ...options.env, SIM_LEDGER: lines.join('\n') } });
          }
          // These commands contact the external fleet service; no product decision is fabricated here.
          if (['update-all', 'trigger-register', 'els-restart'].includes(options.env.OPS_NODE ?? ''))
            return { rc: 0, stdout: '', stderr: '', timedOut: false };
          throw Error('unexpected shell node ' + options.env.OPS_NODE);
        } });
      return { stdout: JSON.stringify(step), stderr: '', exitCode: 0 };
    },
  } });
  await Promise.all(observing);
  const db = canaryLedger(root);
  try {
    const rows = (db.query('SELECT row FROM results').all() as { row: string }[]).map(r => JSON.parse(r.row));
    return { run, rows, facts: db.query('SELECT fact FROM installs').values() };
  } finally { db.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REMEASURE-FLEET-CANARY-AFTER-RAIL-PROOF',
  title: 'Rail installation gates fleet work on a real canary',
  async run(ctx) {
    // PR #50358: while main advances, the council sees and approves only the measured range.
    const landing = landingScene(0, false, ctx.universeRoot);
    try {
      const devices: CapsuleDevice[] = [];
      for (const _ of [0, 1, 2]) await capsule(landing.dir, 'implement', 'bash', '', {
        spot: true, origin: devices[0]?.origin, ready: d => devices.push(d),
      });
      const origin = devices[0]!.origin;
      const repo = join(landing.dir, 'repo.git');
      git(repo, ['fetch', '-q', origin, 'main']);
      git(repo, ['reset', '-q', '--hard', 'FETCH_HEAD']);
      git(repo, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
      landing.info.commit = landing.main();
      git(repo, ['remote', 'set-url', 'origin', origin]);
      const hosts = devices.map(({ host }, priority) => ({ host, preemptible: true, source: 'ledger' as const,
        roles: ['hand' as const], readiness: { verdict: 'ready' as const, failed: [], passed: ['base', 'work_tree', 'git_identity', 'eln_version', 'gh', 'codex'], at: new Date().toISOString() },
        hq: false, paid: false, paidApproved: false, health: 'healthy' as const, priority, ncpu: 8, note: null }));
      const facts = { ...resourceFacts({ ledgerPath: join(landing.dir, 'world'), policyFile: join(landing.dir, 'policy') }), hosts };
      let measured = '';
      const device = (host: string): CanaryHost => {
        const d = devices.find(v => v.host === host)!;
        git(d.hq, ['config', 'user.name', 'SimKit']);
        git(d.hq, ['config', 'user.email', 'sim@example.invalid']);
        let branch = '';
        return { repo: d.hq, seams: { ...d.seams, readPr: () => ({ state: 'OPEN', branch,
          head: git(origin, ['rev-parse', branch]).trim(), base: measured, crossRepository: false }) },
          gh(args) {
            if (args[1] === 'list') return '';
            if (args[1] === 'create') { branch = args[args.indexOf('--head') + 1]!; return 'https://sim.invalid/pull/' + (devices.indexOf(d) + 1); }
            assert.equal(args[1], 'close');
            return '';
          } };
      };
      const observing: Promise<void>[] = [];
      const canary = { facts, device, sleep: async () => {}, observed: (done: Promise<void>) => { observing.push(done); },
        incident: { stateRoot: landing.dir, policy: loadIncidentPolicy().policy!, fanout: () => {} } };
      const due = landingPolicy().spacing_min;
      landing.land(0, 'src/secret/codex-cli-mirror.ts');
      measured = landing.main();
      landing.land(1, 'src/auth/access.ts');
      git(repo, ['push', '-q', 'origin', 'HEAD:main']);
      await landing.tick(due + 1, { canary });
      assert.deepEqual(landing.ledger.list({ status: 'open' }), []);
      mainCheck(landing.dir, 'green', measured);
      await landing.tick(due + 3, { canary });
      const cards = landing.ledger.list({ status: 'open' });
      assert.equal(cards.length, 1);
      assert.equal(cards[0]!.title.includes(measured.slice(0, 12)), true);
      assert.equal(landing.ledger.show(cards[0]!.id).scqa.c.includes('src/secret/codex-cli-mirror.ts'), true);
      assert.equal(landing.ledger.show(cards[0]!.id).scqa.c.includes('src/auth/access.ts'), false);
      mainCheck(landing.dir, 'green', landing.main());
      const ledger = new DecisionLedger({ stateDir: landing.dir, repoRoot: join(landing.dir, 'repo.git'), releaseRoot: landing.dir,
        now: () => new Date(Date.UTC(2026, 11, 19, 0, due + 4)) });
      ledger.decide(cards[0]!.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'simulation' }, 'read src/secret/codex-cli-mirror.ts');
      await landing.tick(due + 5, { canary });
      await Promise.all(observing);
      assert.deepEqual(landing.decisions(), ['council-approve']);
      assert.equal(landing.events().length, 1);
      assert.equal(JSON.stringify(landing.events()).includes(measured.slice(0, 12)), true);
      assert.deepEqual(landing.calls.map(c => c.sha), [measured]);
      const db = canaryLedger(landing.dir);
      try {
        const rows = (db.query('SELECT row FROM results').all() as { row: string }[]).map(r => JSON.parse(r.row));
        assert.deepEqual(db.query('SELECT fact FROM installs').values(), [['fleet-canary-open']], JSON.stringify({ rows, steps: landing.steps(), fires: landing.fires() }));
        assert.deepEqual(rows.map(r => [r.goal.split('-')[0], r.stage, r.reason]).sort(), [
          ['implement', 'S10', 'ok'], ['repair', 'S10', 'ok'], ['repair', 'S10', 'ok'],
        ]);
        assert.equal(rows.every(r => r.installSha === measured), true);
        ctx.recorder.event('council-measured-range', { cards: cards.length, decisions: landing.decisions(), events: landing.events(), calls: landing.calls, rows });
      } finally { db.close(); }
    } finally { rmSync(landing.dir, { recursive: true, force: true }); }
    const entrance = await realEntrance(join(ctx.universeRoot, 'entrance'));
    assert.equal(entrance.run.status, 'done', JSON.stringify(entrance.run));
    assert.deepEqual(entrance.run.path.slice(entrance.run.path.indexOf('install'), entrance.run.path.indexOf('install') + 5),
      ['install', 'canary', 'canary-verify', 'bulk-gate', 'bulk-open']);
    assert.deepEqual(entrance.facts, [['fleet-canary-open']]);
    assert.deepEqual(entrance.rows.map(r => [r.goal.split('-')[0], r.stage, r.reason]).sort(), [
      ['implement', 'S10', 'ok'], ['repair', 'S10', 'ok'], ['repair', 'S10', 'ok'],
    ]);
    ctx.recorder.event('real-rail-entrance', { path: entrance.run.path, rows: entrance.rows, facts: entrance.facts });

    // The fixture runs the production rail graph and rail CLI with simulated hosts,
    // transport and brain. It also exercises placement and a repeated install.
    const spot = await canaryScene(join(ctx.universeRoot, 'spot'), 'spot');
    assert.deepEqual(spot.map(r => [r.goal.split('-')[0], r.stage, r.reason, r.spot]).sort(), [
      ['implement', 'S10', 'ok', true],
      ['repair', 'S10', 'ok', true],
      ['repair', 'S10', 'ok', true],
    ]);
    ctx.recorder.event('spot-canaries', { rows: spot });

    const short = await canaryScene(join(ctx.universeRoot, 'short'), 'short');
    assert.deepEqual(short.map(r => r.kind), ['canary-short']);
    ctx.recorder.event('short-capacity', { rows: short });

    const fault = await canaryScene(join(ctx.universeRoot, 'fault'), 'fault');
    assert.deepEqual(fault.filter(r => r.spot).map(r => [r.stage, r.reason, r.owner]), [
      ['S2', 'host/workrepo-missing', 'GUARDIAN'],
    ]);
    assert.equal(fault.filter(r => r.stage === 'S10' && r.reason === 'ok').length, 2);
    ctx.recorder.event('missing-repository', { rows: fault });
    return { ok: true };
  },
}];
