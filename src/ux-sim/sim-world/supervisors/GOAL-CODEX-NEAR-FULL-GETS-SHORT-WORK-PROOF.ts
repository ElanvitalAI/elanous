// GOAL-CODEX-NEAR-FULL-GETS-SHORT-WORK-PROOF — a nearly full account takes no new long job while another subscription can. Shipped policy, literal usage rows.
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { join } from 'node:path';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { runCodexExec } from '../../../agent-mission/codex-exec.js';
import { resetLlmAccountPackCache } from '../../../kit/resource-facts/llm-accounts.js';
import { resetLlmDecisionCache } from '../../../kit/resource-facts/llm-decide.js';
import { llmAccountsViewYaml } from '../../../kit/resource-facts/llm-pack.js';
import { brainFor, type BrainCandidate, type DoorFacts } from '../../../kit/brain-door/door.js';
import { brainDoorPolicyPath, parseBrainDoorPolicy } from '../../../kit/brain-door/policy.js';
import type { SimWorldScenario } from '../types.js';

const brain = (account: string): BrainCandidate => ({ id: account, provider: 'codex', family: 'gpt', accounts: [account], billing: 'subscription', model: 'terra', signin: null, probed: true });

/** Which account gets the work, with these used percents (null = nobody could read it). The first one named burns slowest, so by pace alone it is always first. */
export function whoGets(role: string, used: Record<string, number | null>, nearFull?: number): string {
  const text = readFileSync(brainDoorPolicyPath(), 'utf8');
  const policy = parseBrainDoorPolicy(nearFull === undefined ? text : text.replace(/^near_full:.*$/mu, `near_full: { percent: ${nearFull} }`)).policy!;
  const names = Object.keys(used), nowMs = Date.now();
  const facts: DoorFacts = { book: new Map(), curvePolicy: null, caps: {}, defaultCapPct: 95, usage: names.map(account => ({ provider: 'codex', account, usedPercent: used[account]!, status: 'ok' })),
    pace: Object.fromEntries(names.map((account, i) => [`codex:${account}`, { state: i ? 'even' : 'cold', ratio: i ? 0.9 : 0.4, endMs: nowMs + 100 * 3_600_000 }])) };
  const r = brainFor({ role, host: 'h', candidates: names.map(brain), nowMs, admit: () => null }, facts, policy);
  return r.ok ? r.id : 'nobody';
}

// The CLI is outside the product: it writes its real session-file format and emits its JSON events.
// When the guard is absent, it completes normally rather than leaving the scene hanging.
async function execAtLine(root: string, allowFreeNext: boolean) {
  const home = join(root, allowFreeNext ? 'free-next' : 'paid-only');
  const file = join(home, 'sessions', '2026', 'rollout-scene.jsonl');
  mkdirSync(join(file, '..'), { recursive: true });
  const child = new EventEmitter() as ChildProcessWithoutNullStreams;
  const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough();
  let kills = 0, steps = 0;
  Object.assign(child, { stdin, stdout, stderr, kill: () => { kills++; child.emit('close', null); return true; } });
  const homePorts = {
    accounts: () => [
      { account: 'team', homes: [join(home, 'team')], credits: false },
      { account: 'default', homes: [join(home, 'default')], credits: true },
      ...(allowFreeNext ? [{ account: 'third', homes: [join(home, 'third')], credits: false }] : []),
    ],
    pace: () => ({}), hasLogin: () => true, owner: () => true, home: () => home,
  };
  const running = runCodexExec({ cwd: home, prompt: 'work', env: { NODE_ENV: 'test', CODEX_HOME: home, ELANOUS_CODEX_ACCOUNT: 'team' }, spawn: () => child, homePorts });
  stdout.write('{"type":"thread.started","thread_id":"scene"}\n');
  for (const used_percent of [94, 95, 99]) {
    if (kills) break;
    steps++;
    writeFileSync(file, JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', rate_limits: { primary: { used_percent }, secondary: null } } }) + '\n', { flag: 'a' });
    stdout.write('{"type":"item.completed","item":{"id":"i","type":"agent_message","text":"step"}}\n');
    await new Promise(resolve => setImmediate(resolve));
  }
  if (!kills) { stdout.write('{"type":"turn.completed"}\n'); child.emit('close', 0); }
  const result = await running;
  stdin.destroy(); stdout.destroy(); stderr.destroy();
  return { reason: result.reason, kills, steps, next: result.atLine?.next ?? null };
}

async function execChecks(root: string) {
  const keys = ['LLM_ACCOUNT_POLICY_PACK', 'LLM_ACCOUNT_POLICY_OVERLAY', 'RESOURCE_FACTS_LEDGER'] as const;
  const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'accounts.yaml'), llmAccountsViewYaml());
  try {
    Object.assign(process.env, { LLM_ACCOUNT_POLICY_PACK: join(root, 'accounts.yaml'), LLM_ACCOUNT_POLICY_OVERLAY: join(root, 'none.yaml'), RESOURCE_FACTS_LEDGER: join(root, 'facts.jsonl') });
    resetLlmAccountPackCache(); resetLlmDecisionCache();
    return { freeNext: await execAtLine(root, true), paidOnly: await execAtLine(root, false) };
  } finally {
    for (const key of keys) if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    resetLlmAccountPackCache(); resetLlmDecisionCache();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CODEX-NEAR-FULL-GETS-SHORT-WORK-PROOF',
  title: 'A nearly full account gets short work only, while another subscription can take the long one',
  async run({ recorder, universeRoot }) {
    const seen = {
      mission: whoGets('implement', { team: 91, third: 82 }), hand: whoGets('hand-hard', { team: 91, third: 82 }), below: whoGets('implement', { team: 89, third: 82 }),
      review: whoGets('review', { team: 91, third: 82 }), everyone: whoGets('implement', { team: 91, third: 93 }), pastTheStop: whoGets('implement', { team: 96, third: 97 }),
      unread: whoGets('implement', { team: null, third: 82 }), moved: whoGets('implement', { team: 91, third: 82 }, 92),
    };
    recorder.event('brain.near-full', seen);
    const want = { mission: 'third', hand: 'third', below: 'team', review: 'team', everyone: 'team', pastTheStop: 'nobody', unread: 'team', moved: 'team' };
    if (JSON.stringify(seen) !== JSON.stringify(want)) return { ok: false, reason: 'A long job went to a nearly full account, or short work was kept from it', diff: JSON.stringify({ seen, want }) };
    const exec = await execChecks(universeRoot);
    const expectedExec = {
      freeNext: { reason: 'account-at-line', kills: 1, steps: 2, next: 'third' },
      paidOnly: { reason: 'account-at-line', kills: 1, steps: 2, next: null },
    };
    recorder.event('codex.exec.stop-line', exec);
    return JSON.stringify(exec) === JSON.stringify(expectedExec) ? { ok: true }
      : { ok: false, reason: 'Codex exec crossed the stop line or selected a paid account', diff: `Expected ${JSON.stringify(expectedExec)}; observed ${JSON.stringify(exec)}` };
  },
}];
