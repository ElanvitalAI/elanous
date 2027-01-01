// CODEX-RUN-USE-READ-DURING-A-STEP-REST-OPEN — Account usage is read while a step runs and unlisted accounts stop at the general line
import { EventEmitter } from 'node:events';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { LiveCodexHomePorts } from '../../../agent-mission/codex-cli-home.js';
import { runCodexExec } from '../../../agent-mission/codex-exec.js';
import { codexAccountLine, watchCodexLine } from '../../../agent-mission/codex-line-stop.js';
import { createMissionOutStore, createProcessAgentRunner } from '../../../agent-mission/mission-out.js';
import { resetLlmAccountPackCache } from '../../../kit/resource-facts/llm-accounts.js';
import { resetLlmDecisionCache } from '../../../kit/resource-facts/llm-decide.js';
import { llmAccountsViewYaml } from '../../../kit/resource-facts/llm-pack.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const POLICY_ENV = ['LLM_ACCOUNT_POLICY_PACK', 'LLM_ACCOUNT_POLICY_OVERLAY', 'RESOURCE_FACTS_LEDGER'] as const;

function fakeProcess() {
  const child = new EventEmitter() as ChildProcessWithoutNullStreams;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let killed = 0;
  Object.assign(child, {
    stdin, stdout, stderr,
    kill: () => { killed++; child.emit('close', null); return true; },
  });
  return { child, stdout, killed: () => killed, spawn: () => child };
}

function writeRateRow(file: string, usedPercent: number): void {
  const row = JSON.stringify({
    type: 'event_msg',
    payload: { type: 'token_count', rate_limits: { primary: { used_percent: usedPercent }, secondary: null } },
  });
  writeFileSync(file, `${row}\n`, { flag: 'a' });
}

async function withPack(root: string, fn: () => Promise<unknown>) {
  const saved = Object.fromEntries(POLICY_ENV.map(k => [k, process.env[k]]));
  try {
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'pack.yaml'), llmAccountsViewYaml());
    Object.assign(process.env, {
      LLM_ACCOUNT_POLICY_PACK: join(root, 'pack.yaml'),
      LLM_ACCOUNT_POLICY_OVERLAY: join(root, 'none.yaml'),
      RESOURCE_FACTS_LEDGER: join(root, 'facts.jsonl'),
    });
    resetLlmAccountPackCache();
    resetLlmDecisionCache();
    return await fn();
  } finally {
    for (const k of POLICY_ENV) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    resetLlmAccountPackCache();
    resetLlmDecisionCache();
  }
}

async function runMidStepEventStop(root: string) {
  const home = join(root, 'mid-event');
  const file = join(home, 'sessions', '2026', 'rollout-t-mid.jsonl');
  mkdirSync(join(file, '..'), { recursive: true });
  const f = fakeProcess();
  const running = runCodexExec({
    cwd: home,
    prompt: 'mid-step event',
    env: { NODE_ENV: 'test', CODEX_HOME: home, ELANOUS_CODEX_ACCOUNT: 'team' },
    spawn: f.spawn,
  });
  f.stdout.write('{"type":"thread.started","thread_id":"t-mid"}\n');
  writeRateRow(file, 95);
  // Step starts (no item.completed yet): usage at exact line 95 must stop immediately.
  f.stdout.write('{"type":"item.started","item":{"id":"step-1","type":"command_execution"}}\n');
  // 400ms: if the fix is absent and item.started did not stop the child, close it so the red check finishes cleanly
  const stopper = setTimeout(() => { f.stdout.write('{"type":"turn.completed"}\n'); f.child.emit('close', 0); }, 400);
  const res = await running;
  clearTimeout(stopper);
  return { reason: res.reason, killed: f.killed(), whyHasLine: res.atLine?.why.includes('95% (line 95%)') ?? false };
}

async function runMidStepSilentFileStop(root: string) {
  const home = join(root, 'mid-silent');
  const file = join(home, 'sessions', '2026', 'rollout-t-silent.jsonl');
  mkdirSync(join(file, '..'), { recursive: true });
  const f = fakeProcess();
  const running = runCodexExec({
    cwd: home,
    prompt: 'mid-step silent file',
    env: { NODE_ENV: 'test', CODEX_HOME: home, ELANOUS_CODEX_ACCOUNT: 'team' },
    spawn: f.spawn,
  });
  f.stdout.write('{"type":"thread.started","thread_id":"t-silent"}\n');
  writeRateRow(file, 94);
  f.stdout.write('{"type":"item.started","item":{"id":"step-1","type":"command_execution"}}\n');
  // 50ms: wait for the initial item.started read (below line) before writing 95% with no stdout line
  await new Promise(done => setTimeout(done, 50));
  const killedBeforeLine = f.killed();
  writeRateRow(file, 95);
  // 600ms: if mid-step file watch is absent, close the child so the red check finishes cleanly
  const stopper = setTimeout(() => { f.stdout.write('{"type":"turn.completed"}\n'); f.child.emit('close', 0); }, 600);
  const res = await running;
  clearTimeout(stopper);
  return {
    killedBeforeLine,
    reason: res.reason,
    killed: f.killed(),
    whyHasLine: res.atLine?.why.includes('95% (line 95%)') ?? false,
  };
}

async function runUnlistedAccountChecks(root: string) {
  const unlistedLine = codexAccountLine('unlisted-acct');
  const home = join(root, 'unlisted-exec');
  const file = join(home, 'sessions', '2026', 'rollout-t-unlisted.jsonl');
  mkdirSync(join(file, '..'), { recursive: true });

  const fHit = fakeProcess();
  const hitRun = runCodexExec({
    cwd: home,
    prompt: 'unlisted hit',
    env: { NODE_ENV: 'test', CODEX_HOME: home, ELANOUS_CODEX_ACCOUNT: 'unlisted-acct' },
    spawn: fHit.spawn,
  });
  fHit.stdout.write('{"type":"thread.started","thread_id":"t-unlisted"}\n');
  writeRateRow(file, 95);
  fHit.stdout.write('{"type":"item.started","item":{"id":"s1","type":"agent_message"}}\n');
  // 400ms: if general line is not enforced, close the child so the red check finishes cleanly
  const hitStopper = setTimeout(() => { fHit.stdout.write('{"type":"turn.completed"}\n'); fHit.child.emit('close', 0); }, 400);
  const hitRes = await hitRun;
  clearTimeout(hitStopper);

  // watchCodexLine with explicit null line for a named account must also enforce the general line.
  const nullHome = join(root, 'unlisted-null-line');
  const nullFile = join(nullHome, 'sessions', '2026', 'rollout-s-null.jsonl');
  mkdirSync(join(nullFile, '..'), { recursive: true });
  writeRateRow(nullFile, 95);
  let nullStopped = 0;
  const watch = watchCodexLine('unlisted-acct', nullHome, null, 's-null', () => { nullStopped++; });
  watch.line('{"type":"item.started","item":{"id":"s1","type":"agent_message"}}');
  watch.close?.();

  // Real runner + fake codex CLI: unlisted account stops at 95% and never falls back to paid credits (`default`).
  const runnerRoot = join(root, 'unlisted-runner');
  const cwd = join(runnerRoot, 'work');
  mkdirSync(cwd, { recursive: true });
  for (const [name, percents] of Object.entries({ 'unlisted-acct': [94, 95, 99], default: [1] })) {
    mkdirSync(join(runnerRoot, name, 'sessions', '2026'), { recursive: true });
    writeFileSync(join(runnerRoot, name, 'auth.json'), JSON.stringify({ tokens: { access_token: 'synthetic' } }));
    writeFileSync(join(runnerRoot, name, 'steps'), percents.join('\n') + '\n');
  }
  writeFileSync(join(runnerRoot, 'codex'), `#!/bin/sh
[ "$1" = exec ] || exit 0
A=$(basename "$CODEX_HOME"); echo "$A" >> "${runnerRoot}/ran"
F="$CODEX_HOME/sessions/2026/rollout-session-$A.jsonl"
echo "{\\"type\\":\\"thread.started\\",\\"thread_id\\":\\"session-$A\\"}"
echo '{"type":"turn_context","payload":{"model":"sim-model"}}' >> "$F"
while read -r P; do
  echo "$A $P" >> "${cwd}/log"
  echo "{\\"type\\":\\"event_msg\\",\\"payload\\":{\\"type\\":\\"token_count\\",\\"rate_limits\\":{\\"primary\\":{\\"used_percent\\":$P,\\"window_minutes\\":10080},\\"secondary\\":null}}}" >> "$F"
  echo '{"type":"item.completed","item":{"id":"i","type":"agent_message","text":"step"}}'
  # Wait for runner stdout reader to process step before next step
  sleep 0.2
done < "$CODEX_HOME/steps"
echo '{"type":"turn.completed"}'
`, { mode: 0o700 });
  const store = createMissionOutStore(runnerRoot);
  const out = join(runnerRoot, 'out.md');
  const record = store.create({ agent: 'codex', account: 'unlisted-acct', model: 'sim-model', prompt: 'THE TASK', cwd, outputPath: out, targetOutputPath: out });
  const ports: LiveCodexHomePorts = {
    accounts: () => [
      { account: 'unlisted-acct', homes: [join(runnerRoot, 'unlisted-acct')], credits: false },
      { account: 'default', homes: [join(runnerRoot, 'default')], credits: true },
    ],
    pace: () => ({}),
    hasLogin: () => true,
    home: () => runnerRoot,
    owner: () => true,
    fleet: () => false,
  };
  const env = { HOME: runnerRoot, PATH: `${runnerRoot}:${process.env.PATH}` };
  const runnerRes = await createProcessAgentRunner(runnerRoot, undefined, env, ports)(record, 'THE TASK', undefined);
  const read = (p: string) => { try { return readFileSync(join(runnerRoot, p), 'utf8').trim(); } catch { return ''; } };

  return {
    unlistedLine,
    hitReason: hitRes.reason,
    hitWhy: hitRes.atLine?.why.includes('unlisted-acct is at 95% (line 95%)') ?? false,
    nullStopped,
    nullHitLine: watch.hit?.line ?? null,
    runnerRan: read('ran').split('\n'),
    runnerLog: read('work/log').split('\n'),
    runnerCode: runnerRes.code,
    runnerNoCredits: runnerRes.stderr?.includes('no other account took it') ?? false,
  };
}

async function runPinnedEdges(root: string) {
  const home = join(root, 'pinned');
  const file = join(home, 'sessions', '2026', 'rollout-t-pin.jsonl');
  mkdirSync(join(file, '..'), { recursive: true });
  const fBelow = fakeProcess();
  const belowRun = runCodexExec({ cwd: home, prompt: 'below', env: { NODE_ENV: 'test', CODEX_HOME: home, ELANOUS_CODEX_ACCOUNT: 'team' }, spawn: fBelow.spawn });
  fBelow.stdout.write('{"type":"thread.started","thread_id":"t-pin"}\n');
  writeRateRow(file, 94.9);
  fBelow.stdout.write('{"type":"item.completed","item":{"id":"i","type":"agent_message","text":"ok"}}\n{"type":"turn.completed"}\n');
  fBelow.child.emit('close', 0);
  const belowRes = await belowRun;

  const fUnnamed = fakeProcess();
  const unnamedRun = runCodexExec({ cwd: home, prompt: 'unnamed', env: { NODE_ENV: 'test', CODEX_HOME: home }, spawn: fUnnamed.spawn });
  fUnnamed.stdout.write('{"type":"thread.started","thread_id":"t-pin"}\n');
  writeRateRow(file, 99);
  fUnnamed.stdout.write('{"type":"item.completed","item":{"id":"i","type":"agent_message","text":"ok"}}\n{"type":"turn.completed"}\n');
  fUnnamed.child.emit('close', 0);
  const unnamedRes = await unnamedRun;

  return { below: belowRes.reason, unnamed: unnamedRes.reason };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CODEX-RUN-USE-READ-DURING-A-STEP-REST-OPEN',
    title: 'Account usage is read while a step runs and unlisted accounts stop at the general line',
    brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
    async run(ctx) {
      const seen = await withPack(ctx.universeRoot, async () => ({
        c1Event: await runMidStepEventStop(ctx.universeRoot),
        c1Silent: await runMidStepSilentFileStop(ctx.universeRoot),
        c2: await runUnlistedAccountChecks(ctx.universeRoot),
        e1: await runPinnedEdges(ctx.universeRoot),
      }));
      ctx.recorder.event('codex.line.during-step', seen as Record<string, unknown>);
      const want = {
        c1Event: { reason: 'account-at-line', killed: 1, whyHasLine: true },
        c1Silent: { killedBeforeLine: 0, reason: 'account-at-line', killed: 1, whyHasLine: true },
        c2: {
          unlistedLine: 95,
          hitReason: 'account-at-line',
          hitWhy: true,
          nullStopped: 1,
          nullHitLine: 95,
          runnerRan: ['unlisted-acct'],
          runnerLog: ['unlisted-acct 94', 'unlisted-acct 95'],
          runnerCode: 1,
          runnerNoCredits: true,
        },
        e1: { below: 'success', unnamed: 'success' },
      };
      return JSON.stringify(seen) === JSON.stringify(want)
        ? { ok: true }
        : simWorldFailure('Account usage was not read during a step or unlisted account did not stop at general line', JSON.stringify({ seen, want }));
    },
  },
];
