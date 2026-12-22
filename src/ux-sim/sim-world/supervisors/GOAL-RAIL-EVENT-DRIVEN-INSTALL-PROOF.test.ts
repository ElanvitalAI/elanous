import { healthyRailHandlers } from '../../../kit/ops-work/rail-fixture.js';
import { afterEach, expect, test } from 'bun:test';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { Command } from 'commander';
import { runGraph } from '../../../graph-runner/runner.js';
import { railLedgerRun, registerRailLedgerCommand } from '../../../cli/rail-ledger-cli.js';
import { projectRail, readRailRows } from '../../../kit/stage-ledger/rail.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { liveShell, liveStepDeps, readStepContext, runOpsStep, type ShellPort } from '../../../kit/ops-work/step.js';
import { loadWorldPhasePolicy } from '../../../world-phase/index.js';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { runGitCommand } from '../../../git-fs/runner.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { loadIncidentPolicy, readIncidents } from '../../../kit/incident/index.js';
import { liveFacts, liveRailInputs, railFacts } from '../../../loops/trigger-facts.js';
import { defaultConditionProbes } from '../../../loops/trigger-conditions.js';
import { runLanding } from '../../../loops/rail-landing-node.js';
import { triggerEventLedgerPath } from '../../../loops/trigger-events.js';
import { listFires, openTriggerRegistry, readTriggerDecl, registerTrigger, setTriggerStage, tickTriggers } from '../../../loops/trigger-registry.js';

const root = resolve(import.meta.dir, '../../../..');
const graph = 'graphs/triggers/rail-on-condition.yaml';
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const at = (m: number) => new Date(Date.UTC(2026, 11, 19, 0, m));
const ops = 'src/kit/brain-supply/live.ts';
/** The main verifier's record. By default it has already passed every landing of a scene. */
export function mainCheck(dir: string, status: string, head: string) {
  mkdirSync(join(dir, 'land-rail'), { recursive: true });
  writeFileSync(join(dir, 'land-rail/main-status.json'), JSON.stringify({ status, head, checkedAt: '2026-12-22T00:00:00Z', failingChecks: status === 'red' ? ['ratchet'] : [], fixPr: 7 }));
}
export function scene(remotes = 0, verified = true) {
  const dir = mkdtempSync(join(isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir(), 'rail-landing-'));
  dirs.push(dir);
  const repo = join(dir, 'repo.git'), vars = { stateRoot: dir, seatState: join(dir, 'seat') };
  const io = { stateRoot: dir, policy: loadIncidentPolicy().policy! };
  mkdirSync(repo);
  let now = at(-1);
  function git(...args: string[]) {
    const r = runGitCommand(repo, ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
      { env: { ...process.env, GIT_COMMITTER_DATE: now.toISOString(), GIT_AUTHOR_DATE: now.toISOString() } });
    if (r.status) throw new Error(r.stderr);
    return r.stdout.trim();
  }
  function land(m: number, path = ops) {
    now = at(m);
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), String(m));
    git('add', path); git('commit', '-qm', path);
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    if (verified) mainCheck(dir, 'green', git('rev-parse', 'HEAD'));
  }
  mkdirSync(vars.seatState); git('init', '-qb', 'main'); git('remote', 'add', 'origin', repo); land(-1, 'README.md');
  const done = join(dir, 'ops-graphs/rail.done'); mkdirSync(dirname(done));
  writeFileSync(done, ''); utimesSync(done, at(-150), at(-150));
  const info: { commit: string; installedAt?: string } = { commit: git('rev-parse', 'HEAD') };
  const ledger = new DecisionLedger({ stateDir: dir, now: () => now, repoRoot: repo, releaseRoot: dir });
  const rows = (file: string) => existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map(s => JSON.parse(s)) : [];
  const events = () => rows(triggerEventLedgerPath(dir)).filter(r => r.topic === 'rail.now');
  const host = 'sim-' + process.pid;
  const world = resolveFacts({ policy: null, actors: Array.from({ length: remotes + 1 }, (_, i) => {
    const name = i ? host + '-' + i : host;
    return { id: 'host:' + name, kind: 'host' as const, host: name, declaredState: 'on' as const,
    state: 'on' as const, reason: null, meta: { tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: 'healthy' } }; }) });
  const calls: { sha: string; actor?: string; why?: string }[] = [], results: number[] = [];
  const cards: string[] = [];
  const fires = (id = 'rail') => {
    const db = openTriggerRegistry(dir, root);
    try { return listFires(db, id); } finally { db.close(); }
  };
  async function tick(m: number, options: { fetchFail?: boolean; updateFail?: boolean; regular?: boolean; unknown?: boolean; partial?: boolean; beforeFetch?: () => void } = {}) {
    const phase = options.regular ? 'dev-normal' : 'gate-window';
    const shell: ShellPort = async (body, o) => {
      const ok = { rc: 0, stdout: '', stderr: '', timedOut: false };
      switch (o.env.OPS_NODE) {
        case 'fetch': options.beforeFetch?.(); return options.fetchFail ? { ...ok, rc: 1 } : liveShell(body, o);
        case 'update-all': return { ...ok, rc: options.updateFail ? 1 : 0 };
        case 'trigger-register': case 'els-restart': return ok; // external fleet commands
        case 'ledger-rc': return { ...ok, rc: projectRail(readRailRows(dir)).lastByKind.rail?.rc ?? 1 };
        case 'all-hosts': return { ...ok, rc: projectRail(readRailRows(dir)).lastByKind.rail?.rc === 5 ? 1 : 0 };
        case 'install': break;
        default: throw new Error('Unexpected shell step ' + o.env.OPS_NODE);
      }
      // Let bash expand the production command. Route its actual argv and environment to the CLI in-process.
      const expanded = await liveShell(`eln() { jq -n --args -- '{env: env, args: $ARGS.positional}' "$@"; }\n` + body, o);
      const { env, args } = JSON.parse(expanded.stdout);
      const program = new Command().exitOverride();
      registerRailLedgerCommand(program);
      const run = program.commands[0]!.commands.find(c => c.name() === 'run')!;
      let rc = 2;
      const stderr: string[] = [];
      run.action(async (argv, opts) => {
        rc = await railLedgerRun(argv, { stateRoot: dir, host, env, err: line => stderr.push(line), installedCommit: () => options.unknown ? null : info.commit,
          worldPhase: () => ({ phase, source: 'ledger', rules: loadWorldPhasePolicy().phases[phase] }),
          readWorldFacts: () => world, installHost: async ({ sha, env, host: target }) => {
            if (options.partial && target === host + '-1') return { ok: false, installedSha: null, detail: 'offline', transportRc: 255 };
            calls.push({ sha, actor: env.ELANOUS_ACTOR, why: env.ELANOUS_WHY });
            return { ok: true, installedSha: sha };
          } }, opts);
      });
      await program.parseAsync(args, { from: 'user' });
      results.push(rc);
      return { ...ok, rc, stderr: stderr.join('\n') };
    };
    now = at(m);
    const db = openTriggerRegistry(dir, root);
    try {
      for (const file of [graph, 'graphs/ops/rail.yaml']) {
        const decl = readTriggerDecl(file, root);
        registerTrigger(db, decl, { now: at(-1), update: true, packageRoot: root });
        if (decl.graphId !== 'rail') setTriggerStage(db, decl.graphId, 'live', now);
      }
      const facts = () => ({ ...liveFacts(dir, vars.seatState, now, liveRailInputs(vars.seatState, info), () => null),
        'release.cutAt': at(options.regular ? 240 : 0).toISOString(), 'release.publishAt': at(options.regular ? 330 : 90).toISOString() });
      for (const only of options.regular ? ['rail'] : ['rail-on-condition', 'rail']) await tickTriggers(db, {
        vars, now: () => now, probes: { ...defaultConditionProbes(), facts, now: () => now },
        runGraph: async (decl, input, runId) => {
          const state = await runGraph(resolve(root, decl.file), { input, runId, quiet: true, deps: { root: dir, inProcessHandlers: healthyRailHandlers,
            runBash: async (body, opts) => {
              const env = { ...opts.env, PATH: process.env.PATH, ELANOUS_STATE_DIR: dir, ELANOUS_SEAT_STATE: vars.seatState };
              const { ctx, doc } = readStepContext(env);
              if (!body.includes('rail-on-landing') && !body.includes('ops-work/step.ts')) throw new Error(body);
              const result = body.includes('rail-on-landing') ? runLanding(input, now, info, io)
                : await runOpsStep(ctx, doc, { ...liveStepDeps(doc, env), raise: () => 'sim', shell, now: () => now });
              return { stdout: JSON.stringify(result), stderr: '', exitCode: 0 };
            } } });
          // File goals and cooldowns use mtime. Keep new writes on the same synthetic clock as the tick.
          for (const file of [done, join(dir, 'ops-graphs/rail.checked')]) {
            if (existsSync(file) && readFileSync(file, 'utf8').includes(runId)) utimesSync(file, now, now);
          }
          return { status: state.status, runId, error: state.reason };
        }, postCard: async (_, text) => { cards.push(text); return 'sim'; }, scheduleAction: async () => {},
      }, { only });
    } finally { db.close(); }
    return events().length;
  }
  return { dir, info, cards, fires, rewind: (sha: string) => git('update-ref', 'refs/heads/main', sha), steps: () => rows(join(dir, 'ops-graphs/rail.jsonl')),
    calls, results, main: () => git('rev-parse', 'HEAD'), land, tick, events, facts: () => railFacts(liveRailInputs(vars.seatState, info), now, dir), ledger, incidents: () => readIncidents(io),
    decisions: () => rows(join(dir, 'loops/rail-on-landing.jsonl')).map(r => r.decision) };
}

test('restart across batch boundary, inside cut to publish, then one lag incident per pair', async () => {
  const s = scene(); s.land(0);
  expect(await s.tick(59)).toBe(0); expect(s.calls).toEqual([]);
  expect(await s.tick(60)).toBe(1);
  const [event] = s.events();
  expect(event).toMatchObject({ actor: 'graph:rail-on-landing/GUARDIAN', why: 'ops landing ' + s.main().slice(0, 12) });
  expect(s.calls).toEqual([{ sha: s.main(), actor: event.actor, why: 'rail: ' + event.why }]);
  expect(s.results).toEqual([0]);
  expect(await s.tick(61)).toBe(1); await s.tick(65);
  expect(s.incidents().map(i => i.owner)).toEqual(['RELEASE-ROCKET']);
  expect(s.incidents()[0]!.meta.detail).toContain('ok rc 0');
  expect(s.decisions()).toEqual(['auto']);
}, 60000);
test('regular rail fails closed when the installed base cannot be verified', async () => {
  const s = scene(); s.land(0);
  await s.tick(119, { regular: true, unknown: true });
  expect(s.calls).toEqual([]);
  expect(s.results).toEqual([2]);
}, 60000);
test('docs only emit nothing', async () => {
  const s = scene(); s.land(0, 'docs/hand.md');
  expect(await s.tick(75)).toBe(0);
  expect(s.decisions()).toEqual(['skipped-docs-only']);
}, 60000);
test('three landings coalesce, docs do not move the deadline or repeat the rail', async () => {
  const s = scene();
  for (const [m, file] of [[0, ops], [5, 'src/worker/fleet-child-harness.ts'], [10, 'src/self-implement/orchestrator.ts']] as const) {
    s.land(m, file); expect(await s.tick(m)).toBe(0);
  }
  s.land(20, 'docs/x.md');
  expect(s.facts()).toMatchObject({ 'rail.opsAhead': true, 'rail.opsDueAt': at(60).toISOString(), 'rail.opsLagMin': 20, 'rail.risky': false });
  expect(await s.tick(59)).toBe(0); expect(await s.tick(60)).toBe(1);
  s.land(66, 'docs/x.md'); expect(await s.tick(71)).toBe(1);
}, 60000);
for (const choice of ['a', 'b', null]) test('council ' + (choice ?? 'timeout'), async () => {
  const s = scene(); s.land(0, choice ? 'src/auth/access.ts' : 'src/fleet/migrations/change.sql');
  expect(await s.tick(60)).toBe(0);
  const [card] = s.ledger.list({ status: 'open' });
  expect(Date.parse(card!.dueAt!)).toBe(+at(75));
  expect(await s.tick(74)).toBe(0);

  if (choice) s.ledger.decide(card!.id, choice, { kind: 'auto', agent: 'OP', delegation: 'simulation' }, 'read src/auth/access.ts');
  expect(await s.tick(75)).toBe(choice === 'b' ? 0 : 1);
  await s.tick(80);
  if (choice === 'b') { await s.tick(119, { regular: true }); expect(s.results).toEqual([4]); expect(s.calls).toEqual([]); }
  expect(s.decisions()).toEqual([choice === 'a' ? 'council-approve' : choice ? 'reject' : 'council-timeout-default']);
}, 60000);

test('a new risky landing cannot ride a previously emitted event', async () => {
  const s = scene(); s.land(0);
  const approved = s.main();
  expect(await s.tick(60, { beforeFetch: () => s.land(61, 'src/irreversible/change.ts') })).toBe(1);
  expect(s.facts()['rail.risky']).toBe(true);
  expect(s.calls.map(c => c.sha)).toEqual([approved]); expect(s.results).toEqual([0]);
  expect(await s.tick(121)).toBe(1);
  expect(s.ledger.list({ status: 'open' })).toHaveLength(1);
  expect(railFacts({ mainSha: 'a'.repeat(45) })['rail.opsAhead']).toBeUndefined();
}, 60000);
