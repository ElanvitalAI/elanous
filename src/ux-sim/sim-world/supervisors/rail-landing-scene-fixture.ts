import { healthyRailHandlers } from '../../../kit/ops-work/rail-fixture.js';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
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
import { defaultMsgStorePath, openMsgStore } from '../../../msg/msg-store.js';
import { railHeld } from '../../../loops/rail-held.js';
import { runLanding } from '../../../loops/rail-landing-node.js';
import { triggerEventLedgerPath } from '../../../loops/trigger-events.js';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import { railCanaryNode } from '../../../worker/rail-canary-nodes.js';
import type { Ports as CanaryPorts } from '../../../worker/fleet-canary.js';
import { defaultProductionInProcessHandlers } from '../../../graph-runner/in-process-registry.js';
import { listFires, openTriggerRegistry, readTriggerDecl, registerTrigger, setTriggerStage, tickTriggers } from '../../../loops/trigger-registry.js';

const root = resolve(import.meta.dir, '../../../..');
const graph = 'graphs/triggers/rail-on-condition.yaml';
const railGraphId = 'rail';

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
export function scene(remotes = 0, verified = true, universeRoot?: string) {
  const baseRoot = universeRoot ?? (isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir());
  mkdirSync(baseRoot, { recursive: true });
  const dir = mkdtempSync(join(baseRoot, 'rail-landing-'));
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
  async function tick(m: number, options: { canary?: CanaryPorts; rail?: Partial<import('../../../cli/rail-ledger-cli.js').RailLedgerCliDeps>; fetchFail?: boolean; updateFail?: boolean; regular?: boolean; unknown?: boolean; partial?: boolean; hqFail?: string; beforeFetch?: () => void; onInstall?: () => void | Promise<void>; phase?: 'gate-window' | 'publish'; releaseStep?: () => Promise<string | null>; sleep?: (ms: number) => Promise<void> } = {}) {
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
      const stderr: string[] = [], stdout: string[] = [];
      run.action(async (argv, opts) => {
        rc = await railLedgerRun(argv, { stateRoot: dir, host, env, out: line => stdout.push(line), err: line => stderr.push(line), now: () => now,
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
      return { ...ok, rc, stdout: stdout.join('\n'), stderr: stderr.join('\n') };
    };
    now = at(m);
    const db = openTriggerRegistry(dir, root);
    try {
      for (const file of [graph, 'graphs/ops/rail.yaml']) {
        const decl = readTriggerDecl(file, root);
        registerTrigger(db, decl, { now: at(-1), update: true, packageRoot: root });
        if (decl.graphId !== railGraphId) setTriggerStage(db, decl.graphId, 'live', now);
      }
      const facts = () => ({ ...liveFacts(dir, vars.seatState, now, liveRailInputs(vars.seatState, info, dir, now), () => null),
        'release.cutAt': at(options.regular ? 240 : 0).toISOString(), 'release.publishAt': at(options.regular ? 330 : 90).toISOString() });
      for (const only of options.regular ? ['rail'] : ['rail-on-condition', 'rail']) await tickTriggers(db, {
        vars, now: () => now, probes: { ...defaultConditionProbes(), facts, now: () => now },
        runGraph: async (decl, input, runId) => {
          const state = await runGraph(resolve(root, decl.file), { input, runId, quiet: true, deps: { root: dir,
            inProcessHandlers: options.canary ? { ...defaultProductionInProcessHandlers(), 'rail-canary': railCanaryNode(dir, options.canary) } : healthyRailHandlers,
            runBash: async (body, opts) => {
              const env = { ...opts.env, NODE_ENV: opts.env?.NODE_ENV ?? process.env.NODE_ENV, PATH: process.env.PATH, ELANOUS_STATE_DIR: dir, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_SEAT_STATE: vars.seatState };
              const { ctx, doc } = readStepContext(env);
              if (!body.includes('rail-on-landing') && !body.includes('ops-work/step.ts')) throw new Error(body);
              const result = body.includes('rail-on-landing') ? runLanding(input, now, info, io)
                : await runOpsStep(ctx, doc, { ...liveStepDeps(doc, env), raise: () => 'sim', shell, now: () => now });
              return { stdout: JSON.stringify(result), stderr: '', exitCode: 0 };
            } } });
          // The played canary is green (healthyRailHandlers): its ledger says so for the builds this scene installed.
          if (!options.canary) {
            const canaries = canaryLedger(dir);
            try { for (const c of calls) {
              canaries.query("UPDATE installs SET fact='fleet-canary-open' WHERE installSha=?").run(c.sha);
              canaries.query("INSERT OR IGNORE INTO results VALUES (?, 'implement-1', '{\"reason\":\"ok\"}')").run(c.sha);
            } } finally { canaries.close(); }
          }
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
