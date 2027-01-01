// The local SSH hop runs this entry in its own HOME. The driver supplies the graph argv and environment.
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, realpathSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import type { BatchGoal } from '../../../worker/fleet-batch.js';
import { classifyCapsuleStage } from '../../../worker/capsule-stage.js';
import { budgetMarker } from '../../../self-implement/implement-budget.js';
import { loadFleetPoolPolicy } from '../../../worker/fleet-pool.js';
import { TSC_HEAP_MB } from '../../../typecheck-ratchet.js';
import { parseHqRelayRef } from '../../../llm/brain-relay/policy.js';
import { appendRunLedgerEntry, type RunLedgerEntry } from '../../../self-implement/run-ledger.js';

// The scene's folder is named by the scene (SIM_HOME). It used to be read from HOME: a start that lost the made-up HOME wrote «trace» into a real home.
const { SIM_HOME: home, FAULT: fault, PR, BRANCH } = process.env;
if (!home) throw Error('SIM_HOME missing: the scene names its folder, the home is never used');
const mark = (s: string) => appendFileSync(join(home, 'trace'), s);
const root = process.env.ELANOUS_STATE_DIR!;
export async function runCapsule(argv: string[], goal: BatchGoal) {
  const env = process.env;
  const feature = readFileSync(argv[argv.indexOf('--feature-file') + 1]!, 'utf8');
  const base = argv[argv.indexOf('--base') + 1]!;
  const config = argv[argv.indexOf('--config-dir') + 1]!;
  if (!argv.includes('--config-dir') || !argv.includes('implement') || !argv.includes('--base') ||
      !argv.includes('--feature-file') || !argv.includes(goal.pr || fault === 'canary' || fault === 'hq-seen' || ['heap','G'].includes(fault!) ? '--no-open-pr' : '--open-pr'))
    throw Error('Unexpected fleet graph invocation');
  mark('L');
  if (fault === 'entrance') delete env.ELANOUS_HARNESS_ENTRANCE;
  if (!env.ELANOUS_HARNESS_ENTRANCE) throw Error('ELANOUS_HARNESS_ENTRANCE missing');

  const relay = parseHqRelayRef(env.ELANOUS_LLM_MODEL);
  if (relay && !env.ELANOUS_BRAIN_RELAY_URL) throw Error('relay URL missing');
  const ref = 'fleet/' + goal.id;
  const probe = /Edit only (\.fleet-canary\/[a-z.-]+) to contain exactly "([a-f0-9-]+)"/.exec(goal.goal) ?? /The test itself writes (\.fleet-canary\/[a-z.-]+)\. /.exec(goal.goal);
  const agent = join(home!, 'bin', 'agent');
  writeFileSync(agent, `#!${process.execPath}
import { applyCliUniverseFlags } from '${resolve(import.meta.dir, '../../../cli/universe-flags.ts')}';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
const env = {...process.env}, argv = [...process.argv];
applyCliUniverseFlags();
appendFileSync(process.env.HOME+'/receipt', JSON.stringify({argv,env,mode:process.env.ELANOUS_LLM_MODE})+'\\n');
if (${JSON.stringify(fault !== 'hq-seen')} && process.env.ELANOUS_LLM_MODE !== 'real') process.exit(1);
const probe = ${JSON.stringify(probe)};
if (probe && await Bun.file(process.env.HOME+'/drift').exists())
  Bun.spawnSync(['git','commit','--allow-empty','-qm','different parent']);
if (probe && !probe[2]) { if (Bun.spawnSync([process.execPath,'test','./'+probe[1]+'.test.js']).exitCode) process.exit(1); }
else if (probe) { mkdirSync('.fleet-canary',{recursive:true}); writeFileSync(probe[1],probe[2]+'\\n'); }
else if(process.env.FAULT !== 'unchanged') appendFileSync('README.md','// edited\\n');`, { mode: 0o755 });
  let failure = '';
  const { defaultSeams } = await import('../../../self-implement/seams.js');
  const seams = defaultSeams({ repoRoot: process.cwd(), configDir: config, stateDir: config, approvePr: async () => true, ptyAvailable: () => true,
    runHeadlessGoalLoopPty: async opts => {
      // The login PTY is rebuilt only from explicit options (ELANOUS_HARNESS_ENTRANCE included): fault=pty proves the entrance reaches the child without the graph environment.
      const child = { HOME: home, SIM_HOME: home, PATH: process.env.PATH, FAULT: fault, ...opts.childEnv,
        ELANOUS_STATE_DIR: opts.stateDir, ELANOUS_STATE_DIR_SOURCE: opts.stateDirSource };
      const actual: Record<string, string | undefined> = fault === 'pty' ? child : { ...env, FAULT: fault, ...opts.childEnv };
      if (fault === 'B' || fault === 'relay-off') delete actual.ELANOUS_LLM_MODEL;
      if (fault === 'symlink') actual.ELANOUS_STATE_DIR = join(home!, 'alias/.elanous-test');
      const stamp = actual.ELANOUS_STATE_DIR;
      const alias = !!stamp && stamp !== config && realpathSync(stamp) === realpathSync(config);
      const r = spawnSync('agent', ['--config-dir', opts.configDir!, '--real-llm'], { cwd: opts.cwd, env: { ...actual, NODE_ENV: 'test' }, encoding: 'utf8' });
      if (r.status !== 0) failure = r.error?.message || r.stderr || (alias ? 'universe not derived' : fault === 'pty' && !opts.childEnv?.ELANOUS_HARNESS_ENTRANCE ? 'env dropped' : 'fake-llm');
      mark('A');
      const completed = r.status === 0;
      return { ok: true, transcript: failure || (fault === 'unchanged' ? budgetMarker : 'edited'), toolCalls: completed ? 1 : 0, reachedCompletion: completed,
        timedOut: false, exitReason: 'child-exit', exitCode: r.status, ptyId: goal.id! };
    } });
  writeFileSync(join(home!, 'bin/tsc'), `#!/bin/sh
ulimit -c 0
printf V >> "$HOME/trace"
NODE_OPTIONS="${fault === 'heap' || fault === 'G' ? '--max-old-space-size=' + loadFleetPoolPolicy().bodies['child-harness'].rssMb : '$NODE_OPTIONS'}"
echo "$NODE_OPTIONS" > "$HOME/heap"
case "$NODE_OPTIONS" in *--max-old-space-size=${TSC_HEAP_MB}) exit 0;; *) kill -ABRT $$;; esac`, { mode: 0o755 });
  const { runSelfImplement } = await import('../../../self-implement/orchestrator.js');
  const { extractGoalFixedLayer } = await import('../../../self-implement/goal-elaborate.js');
  const events: string[] = [];
  const result = await runSelfImplement({
    // A rejected card stops the work only when the goal has no fixed line of its own (#53486): I takes those lines out with the contract.
    feature: fault === 'I' ? feature.split('## CONTRACT')[0]!.split('\n').filter(line => !extractGoalFixedLayer(line).invariants.length).join('\n') : feature, engine: 'graph',
    completion: argv.includes('--open-pr') ? 'pr' : 'worktree-only', branchName: fault === 'hq-seen' ? `sim/hq-seen-${goal.id}` : goal.pr ? 'sim/repair' : BRANCH,
    base: base === 'elanous:default-branch' ? 'main' : base, maxReworkRounds: 0, memory: false,
    seams: { ...seams,
      ...(fault === 'hq-seen' ? { writeRunLedger: (entry: RunLedgerEntry) => { appendRunLedgerEntry(entry); events.push(entry.event); } } : {}),
      elaborateCallLLM: async ({ systemPrompt }) => JSON.stringify(systemPrompt?.includes('elaborate') ?
        { files: probe ? (goal.pr ? [probe[1]] : []) : goal.pr ? [ref, 'README.md'] : ['README.md'],
          newFiles: probe && !goal.pr ? [probe[1]] : [], requirements: [probe?.[1] ?? ref], stage: 'implement', level: 'L1',
          firstTest: { path: 'proof.test.ts', name: 'proof', redReason: 'missing edit' } } : { consistent: true, violations: [] }),
    },
  });
  if (fault === 'hq-seen') writeFileSync(join(home!, `arrival-${goal.id}.json`), JSON.stringify({ id: goal.id, stage: result.stage, detail: result.detail ?? null, events }));
  if (result.gate && !result.gate.passed) writeFileSync(join(home!, 'gate.log'), result.gate.log ?? '');
  if (result.ok) writeFileSync(join(home!, 'walk'), readFileSync(join(root, 'graph-runs/si-pipeline', result.graphRunId + '.json')));
  // A repair with no edits ends as 'nothing to ship'. Keep the earlier CLI verdict for harvest.
  if (failure) writeFileSync(join(home!, 'launch-error'), failure);
  return { ...result, detail: result.gate?.log?.match(/.*SIGABRT.*/)?.[0] || result.detail };
}

export async function worker(goal: BatchGoal) {
  if (fault === 'canary') {
    const { contractFromGoal } = await import('../../../kit/goal-contract/index.js');
    const { principlesDoor } = await import('../../../kit/principles-lint/live.js');
    const { batchDispatchEnv } = await import('../../../worker/fleet-batch-run-record.js');
    if (!process.env[batchDispatchEnv.run] || goal.cellId || !goal.indivisible) throw Error('Invalid canary dispatch');
    principlesDoor('launch', { subject: 'goal', id: goal.id!, evidenceTags: [], contract: contractFromGoal(goal),
      goalText: goal.goal, targetPaths: goal.files, repoRoot: process.cwd() });
  }
  mkdirSync(root, { recursive: true });
  const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
  const driver = createChildHarnessFleetDriver({ ...realChildHarnessHost, prExists: ref => ref === PR,
    start(argv, cwd, env) {
      const exec = `import {runCapsule} from ${JSON.stringify(import.meta.path)};
        try { console.log(JSON.stringify(await runCapsule(...JSON.parse(process.env.INPUT)))) }
        catch(e) { console.log(JSON.stringify({stage:'error', detail:String(e)})) }`;
      const child = spawn(process.execPath, ['-e', exec], { cwd, detached: true, stdio: ['pipe','pipe','pipe'],
        env: { ...env, NODE_ENV: 'test', SIM_HOME: home, ELANOUS_TSC_SLOT_DIR: join(home!, 'slots'), INPUT: JSON.stringify([argv, goal]), FAULT: fault, PR, BRANCH } });
      if (fault === 'killed') {
        child.once('close', (_, signal) => writeFileSync(join(home!, 'killed'), String(signal)));
        child.kill('SIGKILL');
      }
      return child;
    },
  }, { afterDone: null, rulesGatePolicy: null, salvagePushPolicy: null, spotCheckpointPolicy: null });
  const brainEnv = goal.brainEnv ?? { ELANOUS_LLM_MODEL: process.env.ELANOUS_LLM_MODEL, ELANOUS_BRAIN_RELAY_URL: process.env.ELANOUS_BRAIN_RELAY_URL };
  // Use the worker's no-PR runtime for compiler faults so blocked draft preservation cannot publish failed work.
  const runtime = ['heap','G','hq-seen'].includes(fault!) ? 'graph-ship' : undefined;
  const { ref } = await driver.spawn({ owner: 'sim', goal: goal.goal,
    params: { repo: process.cwd(), base: goal.base, goalId: goal.id, runtime, repairPr: goal.pr, brainEnv } }, policy, () => {});
  if (fault === 'killed') await driver.stop(ref, 'worker connection closed');
  await driver.cleanup!(ref, policy);
  if (fault === 'killed') process.exit(255);
  const { result } = await driver.collect(ref, policy, 'done');
  const error = join(home!, 'launch-error');
  const detail = existsSync(error) ? readFileSync(error, 'utf8') : '';
  const envelope = { id: goal.id, workerId: ref, left: [], state: result?.ok && !detail ? 'done' : 'failed', summary: [detail, result?.summary].filter(Boolean).join(' · ') };
  console.log(JSON.stringify({ envelopes: [{ ...envelope, ...classifyCapsuleStage(envelope) }] }));
}
