// The trigger and landing handler are real; git, the installed build and main-check records are synthetic.
import { stateDirSourceForChild } from '../../../agent/identity-env.js';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { Command } from 'commander';
import { runGraph } from '../../../graph-runner/runner.js';
import { healthyRailHandlers } from '../../../kit/ops-work/rail-fixture.js';
import { railLedgerRun, registerRailLedgerCommand } from '../../../cli/rail-ledger-cli.js';
import { liveShell, liveStepDeps, readStepContext, runOpsStep, type ShellPort } from '../../../kit/ops-work/step.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { loadWorldPhasePolicy } from '../../../world-phase/index.js';
import { projectRail, readRailRows } from '../../../kit/stage-ledger/rail.js';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import { dirname, join, resolve } from 'node:path';
import { runGitCommand } from '../../../git-fs/runner.js';
import { recordGreen } from '../../../land-graph/train/main-red-state.js';
import { loadIncidentPolicy, readIncidents } from '../../../kit/incident/index.js';
import { runLanding } from '../../../loops/rail-landing-node.js';
import { decidedMain } from '../../../loops/rail-landing.js';
import { liveFacts, liveRailInputs, railFacts } from '../../../loops/trigger-facts.js';
import { defaultConditionProbes } from '../../../loops/trigger-conditions.js';
import { listFires, openTriggerRegistry, readTriggerDecl, registerTrigger, setTriggerStage, tickTriggers } from '../../../loops/trigger-registry.js';
import { triggerEventLedgerPath } from '../../../loops/trigger-events.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Both scene paths use an explicitly isolated root; never inherit its parent's provenance.
export function sceneStepEnv(env: Partial<NodeJS.ProcessEnv> | undefined, stateRoot: string, seatState: string): NodeJS.ProcessEnv {
  return { NODE_ENV: process.env.NODE_ENV, ...env, PATH: env?.PATH ?? process.env.PATH ?? '', ELANOUS_STATE_DIR: stateRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_SEAT_STATE: seatState };
}

const prScenarios = (() => {
const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const CONDITION_GRAPH = 'graphs/triggers/rail-on-condition.yaml';
const RAIL_GRAPH = 'graphs/ops/rail.yaml';
const at = (minutes: number) => new Date(Date.UTC(2026, 11, 19, 0, minutes));

function writeMainGreen(dir: string, head: string) {
  mkdirSync(join(dir, 'land-rail'), { recursive: true });
  writeFileSync(join(dir, 'land-rail/main-status.json'), JSON.stringify({
    status: 'green', head, checkedAt: '2026-12-22T00:00:00Z', failingChecks: [], fixPr: 7,
  }));
  const path = join(dir, 'land-rail/installable-main.json');
  const passed: string[] = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')).passed : [];
  writeFileSync(path, JSON.stringify({ head, at: '2026-12-22T00:00:00Z', since: {}, passed: [...passed, head] }));
}

const originalScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SAME-LEVERAGE-NEXT-INSTALL',
    title: 'An approved urgent install proceeds after an install requested for the same urgent commit finishes one commit short',
    async run(ctx) {
      const dir = ctx.universeRoot;
      const repo = join(dir, 'repo.git');
      const vars = { stateRoot: dir, seatState: join(dir, 'seat') };
      const io = { stateRoot: dir, policy: loadIncidentPolicy().policy! };
      mkdirSync(repo, { recursive: true });
      mkdirSync(vars.seatState, { recursive: true });

      let now = at(-1);
      const git = (...args: string[]) => {
        const r = runGitCommand(repo, ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
          { env: { ...process.env, GIT_COMMITTER_DATE: now.toISOString(), GIT_AUTHOR_DATE: now.toISOString() } });
        if (r.status) throw new Error(r.stderr);
        return r.stdout.trim();
      };
      const land = (m: number, path: string, verified: boolean) => {
        now = at(m);
        mkdirSync(dirname(join(repo, path)), { recursive: true });
        writeFileSync(join(repo, path), String(m));
        git('add', path);
        git('commit', '-qm', path);
        git('update-ref', 'refs/remotes/origin/main', 'HEAD');
        const sha = git('rev-parse', 'HEAD');
        if (verified) writeMainGreen(dir, sha);
        return sha;
      };

      git('init', '-qb', 'main');
      git('remote', 'add', 'origin', repo);
      const base = land(-1, 'README.md', true);
      const done = join(dir, 'ops-graphs/rail.done');
      mkdirSync(dirname(done), { recursive: true });
      writeFileSync(done, '');
      utimesSync(done, at(-150), at(-150));

      const info: { commit: string; installedAt?: string } = {
        commit: base,
        installedAt: '2026-12-19T00:00:00Z',
      };
      mkdirSync(join(dir, 'cos/council'), { recursive: true });
      writeFileSync(join(dir, 'cos/council/minutes.jsonl'), JSON.stringify({
        table: [{ id: 'claim', state: 'red', red: ['stuck_hands_open', 'idle_with_work', 'assign_starvation'] }],
      }) + '\n');

      const expectedFirst = land(9, 'src/kit/brain-supply/live.ts', true);
      const urgent = land(10, 'src/loops/trigger-registry.ts', false);

      const host = `sim-${process.pid}-${ctx.seed}`;
      const world = resolveFacts({
        policy: null,
        actors: [{
          id: `host:${host}`,
          kind: 'host' as const,
          host,
          declaredState: 'on' as const,
          state: 'on' as const,
          reason: null,
          meta: { tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: 'healthy' },
        }],
      });

      const calls: { sha: string; actor?: string; why?: string }[] = [];
      const readEvents = () => {
        const path = triggerEventLedgerPath(dir);
        if (!existsSync(path)) return [] as Array<{ id: string; topic: string; why?: string }>;
        return readFileSync(path, 'utf8')
          .trim()
          .split('\n')
          .filter(Boolean)
          .map(line => JSON.parse(line) as { id: string; topic: string; why?: string })
          .filter(r => r.topic === 'rail.now');
      };

      const tick = async (m: number) => {
        const phase = 'gate-window' as const;
        const shell: ShellPort = async (body, o) => {
          const ok = { rc: 0, stdout: '', stderr: '', timedOut: false };
          switch (o.env.OPS_NODE) {
            case 'fetch': return liveShell(body, o);
            case 'update-all': return ok;
            case 'trigger-register':
            case 'els-restart': return ok;
            case 'ledger-rc': return { ...ok, rc: projectRail(readRailRows(dir)).lastByKind.rail?.rc ?? 1 };
            case 'all-hosts': return { ...ok, rc: projectRail(readRailRows(dir)).lastByKind.rail?.rc === 5 ? 1 : 0 };
            case 'install': break;
            default: throw new Error('Unexpected shell step ' + o.env.OPS_NODE);
          }
          const expanded = await liveShell(`eln() { jq -n --args -- '{env: env, args: $ARGS.positional}' "$@"; }\n` + body, o);
          const { env, args } = JSON.parse(expanded.stdout);
          const program = new Command().exitOverride();
          registerRailLedgerCommand(program);
          const run = program.commands[0]!.commands.find(c => c.name() === 'run')!;
          let rc = 2;
          const stderr: string[] = [];
          run.action(async (argv, opts) => {
            rc = await railLedgerRun(argv, {
              stateRoot: dir,
              host,
              env,
              err: line => stderr.push(line),
              now: () => now,
              releaseStep: async () => null,
              installedCommit: () => info.commit,
              worldPhase: () => ({ phase, source: 'ledger', rules: loadWorldPhasePolicy().phases[phase] }),
              readWorldFacts: () => world,
              installHost: async ({ sha, env: callEnv }) => {
                calls.push({ sha, actor: callEnv.ELANOUS_ACTOR, why: callEnv.ELANOUS_WHY });
                return { ok: true, installedSha: sha };
              },
            }, opts);
          });
          await program.parseAsync(args, { from: 'user' });
          return { ...ok, rc, stderr: stderr.join('\n') };
        };

        now = at(m);
        const db = openTriggerRegistry(dir, REPO_ROOT);
        try {
          const condDecl = readTriggerDecl(CONDITION_GRAPH, REPO_ROOT);
          registerTrigger(db, condDecl, { now: at(-1), update: true, packageRoot: REPO_ROOT });
          setTriggerStage(db, condDecl.graphId, 'live', now);
          const railDecl = readTriggerDecl(RAIL_GRAPH, REPO_ROOT);
          registerTrigger(db, railDecl, { now: at(-1), update: true, packageRoot: REPO_ROOT });
          const facts = () => ({
            ...liveFacts(dir, vars.seatState, now, liveRailInputs(vars.seatState, info, dir, now), () => null),
            'release.cutAt': at(0).toISOString(),
            'release.publishAt': at(90).toISOString(),
          });
          for (const only of ['rail-on-condition', 'rail'] as const) {
            await tickTriggers(db, {
              vars,
              now: () => now,
              probes: { ...defaultConditionProbes(), facts, now: () => now },
              runGraph: async (decl, input, runId) => {
                const state = await runGraph(resolve(REPO_ROOT, decl.file), {
                  input,
                  runId,
                  quiet: true,
                  deps: {
                    root: dir,
                    inProcessHandlers: healthyRailHandlers,
                    runBash: async (body, opts) => {
                      const env = sceneStepEnv(opts.env, dir, vars.seatState);
                      const { ctx: stepCtx, doc } = readStepContext(env);
                      if (!body.includes('rail-on-landing') && !body.includes('ops-work/step.ts')) throw new Error(body);
                      const result = body.includes('rail-on-landing')
                        ? runLanding(input, now, info, io)
                        : await runOpsStep(stepCtx, doc, { ...liveStepDeps(doc, env), raise: () => 'sim', shell, now: () => now });
                      return { stdout: JSON.stringify(result), stderr: '', exitCode: 0 };
                    },
                  },
                });
                const canaries = canaryLedger(dir);
                try {
                  for (const c of calls) {
                    canaries.query("UPDATE installs SET fact='fleet-canary-open' WHERE installSha=?").run(c.sha);
                    canaries.query("INSERT OR IGNORE INTO results VALUES (?, 'implement-1', '{\"reason\":\"ok\"}')").run(c.sha);
                  }
                } finally {
                  canaries.close();
                }
                for (const file of [done, join(dir, 'ops-graphs/rail.checked')]) {
                  if (existsSync(file) && readFileSync(file, 'utf8').includes(runId)) utimesSync(file, now, now);
                }
                return { status: state.status, runId, error: state.reason };
              },
              postCard: async () => 'sim',
              scheduleAction: async () => {},
            }, { only });
          }
        } finally {
          db.close();
        }
        return readEvents().length;
      };

      try {
        // U1: first install is asked for by urgent commit, ends one commit short (expectedFirst).
        const asksAtFirst = await tick(30);
        if (asksAtFirst !== 1) return simWorldFailure(`U1: expected 1 ask at tick 30, got ${asksAtFirst}`);
        const first = calls[0]?.sha;
        if (!first || first !== expectedFirst || first === urgent) {
          return simWorldFailure(`U1: expected first install at ${expectedFirst} (short of ${urgent}), got ${first ?? 'none'}`);
        }

        // First install completes at `first`; now main check passes for `urgent`.
        Object.assign(info, { commit: first, installedAt: at(30).toISOString() });
        writeMainGreen(dir, urgent);

        // C1 & E1: rail-on-condition rechecks at 62 and 64; urgent install proceeds and produces exactly one ask while needed.
        await tick(62);
        const asksAfterRecheck = await tick(64);
        ctx.recorder.event('recheck-after-short-install', {
          asksAfterRecheck,
          calls: calls.map(c => c.sha),
          urgent,
        });
        if (calls.at(-1)?.sha !== urgent) {
          return simWorldFailure(`C1: approved urgent install ${urgent} did not start after short install ${first}; last call was ${calls.at(-1)?.sha ?? 'none'}`);
        }
        if (asksAfterRecheck !== 2) {
          return simWorldFailure(`E1: expected 2 total asks (1 per installed build) across rechecks, got ${asksAfterRecheck}`);
        }
        const fromBases = readEvents().map(e => e.id.split('-from-')[1]?.slice(0, 12));
        if (fromBases[0] !== base.slice(0, 12) || fromBases[1] !== first.slice(0, 12)) {
          return simWorldFailure(`E1: expected event bases [${base.slice(0, 12)}, ${first.slice(0, 12)}], got ${JSON.stringify(fromBases)}`);
        }

        // E2: once installed build contains urgent commit, further rail-on-condition ticks produce no ask.
        Object.assign(info, { commit: urgent, installedAt: at(64).toISOString() });
        const asksAfterUrgentInstalled = await tick(95);
        if (asksAfterUrgentInstalled !== 2) {
          return simWorldFailure(`E2: expected no new ask once urgent commit is installed (still 2), got ${asksAfterUrgentInstalled}`);
        }

        return { ok: true };
      } catch (error) {
        return simWorldFailure(String(error));
      }
    },
  },
];

return originalScenarios;
})();

import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { defaultMsgStorePath, openMsgStore } from '../../../msg/msg-store.js';
import { railHeld } from '../../../loops/rail-held.js';

const root = resolve(import.meta.dir, '../../../..');
const graph = 'graphs/triggers/rail-on-condition.yaml';
const at = (m: number) => new Date(Date.UTC(2026, 11, 19, 0, m));
const ops = 'src/kit/brain-supply/live.ts';
/** The main verifier's record. By default it has already passed every landing of a scene. */
export function mainCheck(dir: string, status: string, head: string) {
  mkdirSync(join(dir, 'land-rail'), { recursive: true });
  writeFileSync(join(dir, 'land-rail/main-status.json'), JSON.stringify({ status, head, checkedAt: '2026-12-22T00:00:00Z', failingChecks: status === 'red' ? ['ratchet'] : [], fixPr: 7 }));
  if (status !== 'green') return;
  const path = join(dir, 'land-rail/installable-main.json'), passed: string[] = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')).passed : [];
  writeFileSync(path, JSON.stringify({ head, at: '2026-12-22T00:00:00Z', since: {}, passed: [...passed, head] }));
}
function scene(dir: string, remotes = 0, verified = true) {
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
  async function tick(m: number, options: { interrupt?: (db: ReturnType<typeof openTriggerRegistry>) => void; rail?: Partial<import('../../../cli/rail-ledger-cli.js').RailLedgerCliDeps>; fetchFail?: boolean; updateFail?: boolean; regular?: boolean; unknown?: boolean; partial?: boolean; hqFail?: string; beforeFetch?: () => void; onInstall?: () => void | Promise<void>; phase?: 'gate-window' | 'publish'; releaseStep?: () => Promise<string | null>; sleep?: (ms: number) => Promise<void> } = {}) {
    const phase = options.regular ? 'dev-normal' : options.phase ?? 'gate-window';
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
        rc = await railLedgerRun(argv, { stateRoot: dir, host, env, err: line => stderr.push(line), now: () => now,
          releaseStep: options.releaseStep ?? (async () => null), ...(options.sleep ? { sleep: options.sleep } : {}), installedCommit: () => options.unknown ? null : info.commit,
          worldPhase: () => ({ phase, source: 'ledger', rules: loadWorldPhasePolicy().phases[phase] }),
          readWorldFacts: () => world, installHost: async ({ sha, env, host: target }) => {
            if (options.partial && target === host + '-1') return { ok: false, installedSha: null, detail: 'offline', transportRc: 255 };
            if (options.hqFail) return { ok: false, installedSha: null, detail: options.hqFail };
            if (target === host) await options.onInstall?.();
            calls.push({ sha, actor: env.ELANOUS_ACTOR, why: env.ELANOUS_WHY });
            return { ok: true, installedSha: sha };
          }, ...options.rail }, opts);
      });
      await program.parseAsync(args, { from: 'user' });
      results.push(rc);
      return { ...ok, rc, stderr: stderr.join('\n') };
    };
    now = at(m);
    const db = openTriggerRegistry(dir, root);
    try {
      options.interrupt?.(db);
      for (const file of [graph, 'graphs/ops/rail.yaml']) {
        const decl = readTriggerDecl(file, root);
        registerTrigger(db, decl, { now: at(-1), update: true, packageRoot: root });
        if (file === graph) setTriggerStage(db, decl.graphId, 'live', now);
      }
      const facts = () => ({ ...liveFacts(dir, vars.seatState, now, liveRailInputs(vars.seatState, info, dir, now), () => null),
        'release.cutAt': at(options.regular ? 240 : 0).toISOString(), 'release.publishAt': at(options.regular ? 330 : 90).toISOString() });
      for (const only of options.regular ? ['rail'] : ['rail-on-condition', 'rail']) await tickTriggers(db, {
        vars, now: () => now, probes: { ...defaultConditionProbes(), facts, now: () => now },
        runGraph: async (decl, input, runId) => {
          const state = await runGraph(resolve(root, decl.file), { input, runId, quiet: true, deps: { root: dir, inProcessHandlers: healthyRailHandlers,
            runBash: async (body, opts) => {
              const env = sceneStepEnv(opts.env, dir, vars.seatState);
              assert.equal(env.ELANOUS_STATE_DIR, dir);
              assert.equal(env.ELANOUS_STATE_DIR_SOURCE, 'explicit');
              assert.equal(stateDirSourceForChild(dir, env), 'explicit');
              const { ctx, doc } = readStepContext(env);
              if (!body.includes('rail-on-landing') && !body.includes('ops-work/step.ts')) throw new Error(body);
              const deps = liveStepDeps(doc, env);
              assert.equal(deps.vars.stateRoot, dir, 'step uses the isolated state root');
              assert.equal(deps.env.ELANOUS_STATE_DIR_SOURCE, 'explicit', 'step receives the isolated root provenance');
              const result = body.includes('rail-on-landing') ? runLanding(input, now, info, io)
                : await runOpsStep(ctx, doc, { ...deps, raise: () => 'sim', shell, now: () => now });
              return { stdout: JSON.stringify(result), stderr: '', exitCode: 0 };
            } } });
          // The played canary is green (healthyRailHandlers): its ledger says so for the builds this scene installed.
          const canaries = canaryLedger(dir);
          try { for (const c of calls) {
            canaries.query("UPDATE installs SET fact='fleet-canary-open' WHERE installSha=?").run(c.sha);
            canaries.query("INSERT OR IGNORE INTO results VALUES (?, 'implement-1', '{\"reason\":\"ok\"}')").run(c.sha);
          } } finally { canaries.close(); }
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
  return { dir, host, info, cards, fires, rewind: (sha: string) => git('update-ref', 'refs/heads/main', sha), steps: () => rows(join(dir, 'ops-graphs/rail.jsonl')),
    calls, results, main: () => git('rev-parse', 'HEAD'), land, revert: () => { git('revert', '--no-edit', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', 'HEAD'); if (verified) mainCheck(dir, 'green', git('rev-parse', 'HEAD')); }, tick, events, facts: () => railFacts(liveRailInputs(vars.seatState, info), now, dir), ledger, incidents: () => readIncidents(io),
    decisions: () => rows(join(dir, 'loops/rail-on-landing.jsonl')).map(r => r.decision) };
}

import { strict as assert } from 'node:assert';
const repairScenarios: readonly SimWorldScenario[] = [{
  id: 'SAME-LEVERAGE-NEXT-INSTALL', title: 'An urgent install follows a short install',
  async run(ctx) {
    const dirRoot = join(ctx.universeRoot, 'rail-scene');
    const runOnce = async (interrupt: boolean) => {
    mkdirSync(dirRoot, { recursive: true });
    const s = scene(dirRoot, 1, false);
    s.info.installedAt = '2026-12-19T00:00:00Z';
    const dir = join(s.dir, 'cos/council'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'minutes.jsonl'), JSON.stringify({ table: [{ id: 'claim', state: 'red', red: ['stuck_hands_open', 'idle_with_work', 'assign_starvation'] }] }) + '\n');
    s.land(9); const first = s.main(); mainCheck(s.dir, 'green', first);
    s.land(10, 'src/loops/trigger-registry.ts'); const urgent = s.main();
    await s.tick(30);
    if (s.events().length !== 1 || s.calls.length !== 2 || s.calls.some(c => c.sha !== first)) return simWorldFailure('first install', 'expected one request and two hosts installing the preceding commit');
    Object.assign(s.info, { commit: first, installedAt: at(30).toISOString() });
    mainCheck(s.dir, 'green', urgent);
    if (interrupt) {
      let opened: ReturnType<typeof openTriggerRegistry> | undefined;
      let failed = false;
      try {
        await s.tick(62, { interrupt: db => { opened = db; throw new Error('simulated middle failure'); } });
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'simulated middle failure') throw error;
        failed = true;
      }
      if (!failed || !opened) return simWorldFailure('middle failure missing', 'expected the interrupted tick to fail');
      let closed = false;
      try { opened.query('SELECT 1').get(); } catch { closed = true; }
      if (!closed) return simWorldFailure('registry leaked', 'the interrupted tick must close its registry');
    }
    await s.tick(62); await s.tick(64);
    if (s.events().length !== 2 || Number(s.calls.length) !== 4 || s.calls.slice(2).some(c => c.sha !== urgent)) return simWorldFailure('urgent install missing or duplicated', 'expected exactly two requests and the urgent install on both hosts');
    s.info.commit = urgent;
    await s.tick(66);
    if (s.events().length !== 2 || Number(s.calls.length) !== 4) return simWorldFailure('installed urgent commit asked again', 'expected no further request');
    if (!interrupt) ctx.recorder.event('rail-installs', { requests: s.events().length, installs: s.calls.length });
    return { ok: true } as const;
    };
    const mainResult = await mainScenario.run(ctx);
    if (!mainResult.ok) return mainResult;
    try {
      const interrupted = await runOnce(true);
      if (!interrupted.ok) return interrupted;
    } finally { rmSync(dirRoot, { recursive: true, force: true }); }
    try { return await runOnce(false); }
    finally { rmSync(dirRoot, { recursive: true, force: true }); }
  },
}];

const mainScenarios: readonly SimWorldScenario[] = [{
  id: 'SAME-LEVERAGE-NEXT-INSTALL',
  title: 'An urgent install is asked again after an earlier install ends short',
  async run(ctx) {
    async function play(interrupt: boolean) {
      const dir = mkdtempSync(join(ctx.universeRoot, 'rail-landing-'));
      try {
      const s = scene(dir, 1, false);
      s.info.installedAt = '2026-12-19T00:00:00Z';
      const council = join(s.dir, 'cos/council');
      mkdirSync(council, { recursive: true });
      writeFileSync(join(council, 'minutes.jsonl'), JSON.stringify({ table: [{ id: 'claim', state: 'red', red: ['stuck_hands_open', 'idle_with_work', 'assign_starvation'] }] }) + '\n');
      s.land(9); mainCheck(s.dir, 'green', s.main());
      s.land(10, 'src/loops/trigger-registry.ts');
      const base = s.info.commit, urgent = s.main();
      assert.equal(await s.tick(30), 1, 'first urgent event');
      const first = s.calls[0]!.sha;
      assert.notEqual(first, urgent, 'first install ends short');
      Object.assign(s.info, { commit: first, installedAt: at(30).toISOString() });
      mainCheck(s.dir, 'green', urgent);
      if (interrupt) throw new Error('synthetic interruption');
      await s.tick(62); await s.tick(64);
      assert.equal(s.calls.at(-1)!.sha, urgent, 'next install reaches urgent commit');
      assert.deepEqual(s.events().map(e => e.id.split('-from-')[1].slice(0, 12)), [base.slice(0, 12), first.slice(0, 12)], 'one ask per installed build');
      s.info.commit = urgent;
      await s.tick(130);
      assert.equal(s.events().length, 2, 'no ask when urgent commit is installed');
      } finally {
        rmSync(dir, { recursive: true, force: true });
        assert.equal(existsSync(dir), false, 'interrupted run cleans its universe');
      }
    }
    await assert.rejects(play(true), /synthetic interruption/);
    await play(false);
    ctx.recorder.event('same-leverage-next-install', { asks: 2, installed: true, recovered: true });
    return { ok: true };
  },
}];
const mainScenario = mainScenarios[0]!;

// SCENE-WRITE-SAME-LEVERAGE-NEXT-INSTALL — An approved urgent install still starts when the previous install ended short of the urgent commit.
// Real: graphs/triggers/rail-on-condition.yaml, graphs/ops/rail.yaml, tickTriggers, runLanding, railLedgerRun, trigger-events. Fake: git remote, host install, clock.

const RUNTIME_ROOT = resolve(import.meta.dir, '../../../..');
const RAIL_ON_CONDITION_GRAPH = 'graphs/triggers/rail-on-condition.yaml';
const OPS_FILE = 'src/kit/brain-supply/live.ts';
const URGENT_FILE = 'src/loops/trigger-registry.ts';

const prAt = (minute: number) => new Date(Date.UTC(2026, 11, 19, 0, minute));

function writeMainCheck(dir: string, status: 'green' | 'red', head: string): void {
  mkdirSync(join(dir, 'land-rail'), { recursive: true });
  writeFileSync(
    join(dir, 'land-rail/main-status.json'),
    JSON.stringify({ status, head, checkedAt: '2026-12-22T00:00:00Z', failingChecks: status === 'red' ? ['ratchet'] : [], fixPr: 7 }),
  );
  if (status !== 'green') return;
  const path = join(dir, 'land-rail/installable-main.json');
  const passed: string[] = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')).passed : [];
  writeFileSync(path, JSON.stringify({ head, at: '2026-12-22T00:00:00Z', since: {}, passed: [...passed, head] }));
}

function setupWorld(dir: string, seed: number) {
  const repo = join(dir, 'repo.git');
  const seatState = join(dir, 'seat');
  const vars = { stateRoot: dir, seatState };
  const io = { stateRoot: dir, policy: loadIncidentPolicy().policy! };
  mkdirSync(repo, { recursive: true });
  mkdirSync(seatState, { recursive: true });

  let now = prAt(-1);
  const git = (...args: string[]) => {
    const r = runGitCommand(
      repo,
      ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
      { env: { ...process.env, GIT_COMMITTER_DATE: now.toISOString(), GIT_AUTHOR_DATE: now.toISOString() } },
    );
    if (r.status) throw new Error(r.stderr);
    return r.stdout.trim();
  };
  const land = (minute: number, path = OPS_FILE) => {
    now = prAt(minute);
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), `${seed}:${minute}`);
    git('add', path);
    git('commit', '-qm', `${path} ${seed}:${minute}`);
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    return git('rev-parse', 'HEAD');
  };

  git('init', '-qb', 'main');
  git('remote', 'add', 'origin', repo);
  const base = land(-1, 'README.md');

  const done = join(dir, 'ops-graphs/rail.done');
  mkdirSync(dirname(done), { recursive: true });
  writeFileSync(done, '');
  utimesSync(done, prAt(-150), prAt(-150));

  const councilDir = join(dir, 'cos/council');
  mkdirSync(councilDir, { recursive: true });
  writeFileSync(
    join(councilDir, 'minutes.jsonl'),
    JSON.stringify({ table: [{ id: 'claim', state: 'red', red: ['stuck_hands_open', 'idle_with_work', 'assign_starvation'] }] }) + '\n',
  );

  const info: { commit: string; installedAt?: string } = { commit: base, installedAt: prAt(0).toISOString() };
  const host = `sim-${process.pid}-s${seed}`;
  const world = resolveFacts({
    policy: null,
    actors: [0, 1].map(i => {
      const name = i ? `${host}-${i}` : host;
      return {
        id: `host:${name}`,
        kind: 'host' as const,
        host: name,
        declaredState: 'on' as const,
        state: 'on' as const,
        reason: null,
        meta: { tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: 'healthy' },
      };
    }),
  });

  const calls: { sha: string; actor?: string; why?: string }[] = [];
  const rows = (file: string) =>
    existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
  const events = () => rows(triggerEventLedgerPath(dir)).filter(r => r.topic === 'rail.now');

  async function tick(minute: number) {
    const phase = 'gate-window';
    const shell: ShellPort = async (body, opts) => {
      const ok = { rc: 0, stdout: '', stderr: '', timedOut: false };
      switch (opts.env.OPS_NODE) {
        case 'fetch':
          return liveShell(body, opts);
        case 'update-all':
        case 'trigger-register':
        case 'els-restart':
          return ok;
        case 'ledger-rc':
          return { ...ok, rc: projectRail(readRailRows(dir)).lastByKind.rail?.rc ?? 1 };
        case 'all-hosts':
          return { ...ok, rc: projectRail(readRailRows(dir)).lastByKind.rail?.rc === 5 ? 1 : 0 };
        case 'install':
          break;
        default:
          throw new Error(`Unexpected shell step ${opts.env.OPS_NODE}`);
      }
      const expanded = await liveShell(`eln() { jq -n --args -- '{env: env, args: $ARGS.positional}' "$@"; }\n` + body, opts);
      const { env, args } = JSON.parse(expanded.stdout);
      const program = new Command().exitOverride();
      registerRailLedgerCommand(program);
      const runCmd = program.commands[0]!.commands.find(c => c.name() === 'run')!;
      let rc = 2;
      const stderr: string[] = [];
      runCmd.action(async (argv, cmdOpts) => {
        rc = await railLedgerRun(
          argv,
          {
            stateRoot: dir,
            host,
            env,
            err: line => stderr.push(line),
            now: () => now,
            releaseStep: async () => null,
            installedCommit: () => info.commit,
            worldPhase: () => ({ phase, source: 'ledger', rules: loadWorldPhasePolicy().phases[phase] }),
            readWorldFacts: () => world,
            installHost: async ({ sha, env: installEnv }) => {
              calls.push({ sha, actor: installEnv.ELANOUS_ACTOR, why: installEnv.ELANOUS_WHY });
              return { ok: true, installedSha: sha };
            },
          },
          cmdOpts,
        );
      });
      await program.parseAsync(args, { from: 'user' });
      return { ...ok, rc, stderr: stderr.join('\n') };
    };

    now = prAt(minute);
    const db = openTriggerRegistry(dir, RUNTIME_ROOT);
    try {
      for (const file of [RAIL_ON_CONDITION_GRAPH, 'graphs/ops/rail.yaml']) {
        const decl = readTriggerDecl(file, RUNTIME_ROOT);
        registerTrigger(db, decl, { now: prAt(-1), update: true, packageRoot: RUNTIME_ROOT });
        if (file === RAIL_ON_CONDITION_GRAPH) setTriggerStage(db, decl.graphId, 'live', now);
      }
      const facts = () => ({
        ...liveFacts(dir, seatState, now, liveRailInputs(seatState, info, dir, now), () => null),
        'release.cutAt': prAt(0).toISOString(),
        'release.publishAt': prAt(90).toISOString(),
      });
      for (const only of ['rail-on-condition', 'rail']) {
        await tickTriggers(
          db,
          {
            vars,
            now: () => now,
            probes: { ...defaultConditionProbes(), facts, now: () => now },
            runGraph: async (decl, input, runId) => {
              const state = await runGraph(resolve(RUNTIME_ROOT, decl.file), {
                input,
                runId,
                quiet: true,
                deps: {
                  root: dir,
                  inProcessHandlers: healthyRailHandlers,
                  runBash: async (body, opts) => {
                    const env = { ...process.env, ...opts.env, PATH: process.env.PATH, ELANOUS_STATE_DIR: dir, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_SEAT_STATE: seatState } as NodeJS.ProcessEnv;
                    assert.equal(env.ELANOUS_STATE_DIR, dir);
                    assert.equal(env.ELANOUS_STATE_DIR_SOURCE, 'explicit');
                    assert.equal(stateDirSourceForChild(dir, env), 'explicit');
                    const { ctx: stepCtx, doc } = readStepContext(env);
                    if (!body.includes('rail-on-landing') && !body.includes('ops-work/step.ts')) throw new Error(body);
                    const result = body.includes('rail-on-landing')
                      ? runLanding(input, now, info, io)
                      : await runOpsStep(stepCtx, doc, { ...liveStepDeps(doc, env), raise: () => 'sim', shell, now: () => now });
                    return { stdout: JSON.stringify(result), stderr: '', exitCode: 0 };
                  },
                },
              });
              const canaries = canaryLedger(dir);
              try {
                for (const c of calls) {
                  canaries.query("UPDATE installs SET fact='fleet-canary-open' WHERE installSha=?").run(c.sha);
                  canaries.query("INSERT OR IGNORE INTO results VALUES (?, 'implement-1', '{\"reason\":\"ok\"}')").run(c.sha);
                }
              } finally {
                canaries.close();
              }
              for (const file of [done, join(dir, 'ops-graphs/rail.checked')]) {
                if (existsSync(file) && readFileSync(file, 'utf8').includes(runId)) utimesSync(file, now, now);
              }
              return { status: state.status, runId, error: state.reason };
            },
            postCard: async () => 'sim',
            scheduleAction: async () => {},
          },
          { only },
        );
      }
    } finally {
      db.close();
    }
    return events().length;
  }

  return { base, info, calls, land, tick, events };
}

const additionalScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SAME-LEVERAGE-NEXT-INSTALL',
    title: 'An approved urgent install still starts when the previous install ended short of the urgent commit',
    async run(ctx) {
      const worldDir = join(ctx.universeRoot, `world-s${ctx.seed}`);
      const w = setupWorld(worldDir, ctx.seed);

      // U1: first install lands one commit before the urgent commit.
      const first = w.land(9, OPS_FILE);
      writeMainCheck(worldDir, 'green', first);
      const urgent = w.land(10, URGENT_FILE);

      const eventsAfterFirst = await w.tick(30);
      ctx.recorder.event('first-tick', { events: eventsAfterFirst, first, urgent, calls: w.calls.length });
      if (eventsAfterFirst !== 1) {
        return simWorldFailure(`U1: expected 1 rail.now ask after first tick, got ${eventsAfterFirst}`, 'expected 1 rail.now ask');
      }
      const installedFirst = w.calls[0]?.sha;
      if (installedFirst !== first || installedFirst === urgent) {
        return simWorldFailure(
          `U1: expected first install to land ${first} (short of ${urgent}), got ${installedFirst ?? 'none'}`,
          'first install did not end short of urgent commit',
        );
      }

      // Advance installed build to `first` and mark `urgent` green, then recheck twice (m=62, 64).
      w.info.commit = first;
      w.info.installedAt = prAt(30).toISOString();
      writeMainCheck(worldDir, 'green', urgent);

      await w.tick(62);
      await w.tick(64);

      const evs = w.events();
      const lastInstalled = w.calls.at(-1)?.sha;
      ctx.recorder.event('next-install-ticks', { events: evs.length, lastInstalled, urgent });

      // C1: approved urgent install starts despite previous install having been asked for by the same urgent commit.
      if (lastInstalled !== urgent) {
        return simWorldFailure(
          `C1: approved urgent install ${urgent} did not start (last installed ${lastInstalled ?? 'none'})`,
          'urgent install dropped after prior install ended short',
        );
      }

      // E1: rechecking before startup produces only one ask per installed build (2 asks total: base and first).
      const bases = evs.map(e => String(e.id ?? '').split('-from-')[1]?.slice(0, 12));
      if (evs.length !== 2 || bases[0] !== w.base.slice(0, 12) || bases[1] !== first.slice(0, 12)) {
        return simWorldFailure(
          `E1: expected 2 asks from [${w.base.slice(0, 12)}, ${first.slice(0, 12)}], got ${evs.length} (${JSON.stringify(bases)})`,
          'expected one ask per installed build',
        );
      }

      // E2: once the installed build contains the urgent commit, ticking again produces no ask.
      w.info.commit = urgent;
      w.info.installedAt = prAt(64).toISOString();
      const callsBeforeE2 = w.calls.length;
      const eventsAfterE2 = await w.tick(95);
      ctx.recorder.event('already-installed-tick', { events: eventsAfterE2, calls: w.calls.length });
      if (eventsAfterE2 !== 2 || w.calls.length !== callsBeforeE2) {
        return simWorldFailure(
          `E2: expected no new ask or install when ${urgent} is already installed, got events=${eventsAfterE2} calls=${w.calls.length}`,
          'unexpected ask when urgent commit already installed',
        );
      }

      ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: w.calls.length });
      return { ok: true };
    },
  },
];
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...prScenarios[0]!,
  async run(ctx) {
    const result = await prScenarios[0]!.run(ctx);
    if (!result.ok) return result;
    const repairResult = await repairScenarios[0]!.run(ctx);
    if (!repairResult.ok) return repairResult;
    return additionalScenarios[0]!.run(ctx);
  },
}];
