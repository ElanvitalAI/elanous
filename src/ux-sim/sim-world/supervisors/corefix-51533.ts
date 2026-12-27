import { join } from 'node:path';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { captainCodeStart } from '../../../kit/elan-organ/captain-code.js';
import { runUnionImplementation } from '../../../kit/elan-organ/union-impl.js';
import type { ElanBrain } from '../../../kit/elan-organ/brain.js';
import { AgentRegistry } from '../../../agent/registry.js';
import { runAgent } from '../../../agent/runner.js';
import { debug } from '../../../debug/log.js';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { CODEX_DEFAULT_MODEL, getProviderForConfig, logAgentTurnUsage } from '../../../llm.js';
import { saveTokens } from '../../../oauth/store.js';
import type { UserConfig } from '../../../user-config/types.js';
import { withRealProviderFakeFetchDevice } from '../../fake-fetch.js';
import type { SimWorldScenario } from '../types.js';

const model = CODEX_DEFAULT_MODEL;
const url = 'https://chatgpt.com/backend-api/codex/responses';
const env = ['CODEX_HOME', 'ELANOUS_CODEX_ACCOUNT_HOME', 'ELANOUS_CODEX_ACCOUNT', 'ELANOUS_REMOTE_CODEX_ACCESS_ONLY', 'ELANOUS_RUN_ID', 'ELANOUS_SPEND_METER_PATH'];

async function runWire(names: (string | undefined)[], omitId = false, toolRounds = false) {
  let calls = 0;
  const usage: any[] = [];
  const log = debug.log;
  debug.log = (...args: Parameters<typeof log>) => {
    if (args[0] === 'llm.usage' && args[1] === 'llm-usage') usage.push(args[2]);
    return log.apply(debug, args);
  };
  const task = new AgentRegistry().register({ name: 'member', systemPrompt: 'Answer.', tools: ['probe'] }, 'Answer.');
  try {
    await withRealProviderFakeFetchDevice([{ url, method: 'POST', response: () => {
      const i = calls++;
      const events: any[] = [{ type: 'response.created', response: { ...(!omitId ? { id: `r${i}` } : {}), ...(names[i] ? { model: names[i] } : {}) } }];
      if (toolRounds && i < 2) events.push({ type: 'response.output_item.done', item: { type: 'function_call', call_id: `call${i}`, name: 'probe', arguments: '{}' } });
      else events.push({ type: 'response.output_text.delta', delta: 'answer' });
      events.push({ type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 11, output_tokens: 7 } } });
      return new Response(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    } }], async () => {
      const provider = getProviderForConfig({ llm: { provider: 'openai-codex', model } } as unknown as UserConfig);
      for await (const _ of runAgent(task, { provider, maxTurns: 3, tools: [{ name: 'probe', description: 'fixture', parameters: { type: 'object', properties: {} } }], dispatchTool: async () => 'ok' })) { /* real runner */ }
    });
  } finally { debug.log = log; }
  return { task, usage, calls };
}

async function unionCase(root: string, mismatch: boolean) {
  const base = 'a'.repeat(40), hosts = ['sim-east', 'sim-west', 'sim-north'];
  let head = base, serial = 0, prs = 0, clock = 0;
  const deliveries = new Map<string, string>();
  const observed: { answer: unknown; usage: unknown }[] = [];
  const git = (args: readonly string[]) => {
    if (args[0] === 'rev-parse') return head;
    if (args[0] === 'ls-remote') return `${deliveries.get(args.at(-1)!)}\t${args.at(-1)}`;
    if (args[0] === 'rev-list') return '1';
    if (args[0] === 'diff') return 'change.ts\0';
    if (args[0] === 'merge') head = args.at(-1)!;
    return '';
  };
  const start = captainCodeStart(async () => { throw Error('Unexpected local worker'); }, {
    code: () => true, source: () => ({ branch: 'fixture-union', base }), localHost: 'sim-captain', git,
    room: () => ({ slots: Object.fromEntries(hosts.map(h => [h, 5])), skipped: [] }), sleep: async () => {},
    remote: { leaseMs: 1, ready: async () => true, async run(_host, unit) {
      const name = mismatch && unit.goal.includes(': research.') ? 'other-model' : model;
      const { task, usage } = await runWire([name], true);
      observed.push({ answer: task.answeredBy?.at(-1)?.model, usage: usage.at(-1)?.model });
      const sha = (++serial).toString(16).padStart(40, '0');
      deliveries.set(`refs/heads/${unit.branch}`, sha);
      const provider = unit.goal.includes(': review.') ? 'fixture-reviewer' : 'fixture-maker';
      return { state: 'finished', envelope: { id: String(serial), goal: unit.goal, lane: '', workerId: String(serial), left: [], state: 'done', summary: 'done', pid: serial,
        measurement: { driver: 'child-harness', rss_mb: 1024, minutes: 60, source: 'synthetic' },
        answeredBy: (task.answeredBy ?? []).map(b => ({ ...b, provider })), selectedBrain: { name: model, model, provider, billing: 'subscription' },
        code: { kind: 'CODE', branch: unit.branch!, base: unit.base!, head: sha, files: ['change.ts'], tests: { head: sha, command: 'bun test change.test.ts', exitCode: 0, receipt: 'PASS' } } } };
    } },
  });
  const result = await runUnionImplementation(root, 'fixture-cell', 'Union change', {
    git, start, hosts: () => hosts, clock: { now: () => clock, wait: async ms => { clock += ms; await Bun.sleep(0); } },
    decompose: async () => ['research', 'make', 'make', 'verify', 'review'].map((role, i) => ({ id: `u${i}`, role, goal: `${role} ${i}` })),
    brain: () => ({ family: 'fixture', model, route: 'fixture-route' } as ElanBrain),
    door: { async open(_need, _brain, launch) { const handle = await launch(); return 'refused' in handle ? handle : { body: handle.elan, host: handle.host, handle }; }, release() {} },
    pr: async () => { prs++; return 42; }, autopsy: async () => 'retry',
    accept: async (pr, pin) => ({ pr, head: pin, url: 'https://example.invalid/pull/42', checks: 'green', landed: false }),
  }, `corefix-${mismatch}`);
  const receipt = JSON.parse(readFileSync(join(root, 'union-receipts.jsonl'), 'utf8').trim());
  return { result, receipt, prs, observed };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-51533', title: 'Codex response attribution regressions',
  async run(ctx) {
    const before = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    const kept = Object.fromEntries(env.map(k => [k, process.env[k]]));
    let externalLedgerDir: string | undefined;
    try {
      const config = join(ctx.universeRoot, 'config');
      setElanousConfigDir(config);
      for (const k of env) delete process.env[k];
      process.env.CODEX_HOME = process.env.ELANOUS_CODEX_ACCOUNT_HOME = join(ctx.universeRoot, 'codex-home');
      process.env.ELANOUS_CODEX_ACCOUNT = 'fixture';
      saveTokens('openai-codex:fixture', { accessToken: 'fixture-access', refreshToken: 'fixture-refresh', expiresAt: Date.now() + 3_600_000, tokenType: 'Bearer' }, { authMode: 'chatgpt', mirrorCodex: false }, join(config, 'auth.json'));
      const noId = await runWire(['other-model'], true);
      const matching = await runWire([model], true);
      const repeat = await runWire([model, 'other-model', model], false, true);
      // Mission scratch can live under ~/.elanous, where the test ledger guard correctly refuses writes.
      // Only the ledger fixture needs an isolated directory outside that protected tree.
      if (isInsideOpsRoot(ctx.universeRoot)) {
        if (isInsideOpsRoot('/tmp')) throw new Error('No safe temporary directory for the spend ledger');
        externalLedgerDir = mkdtempSync('/tmp/corefix-51533-');
      }
      const ledger = join(externalLedgerDir ?? ctx.universeRoot, 'spend.jsonl');
      process.env.ELANOUS_SPEND_METER_PATH = ledger;
      const unknown = await runWire([undefined]);
      const unknownRows = existsSync(ledger) ? readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
      const paidUsage: any[] = [];
      const originalLog = debug.log;
      debug.log = (...args: Parameters<typeof originalLog>) => {
        if (args[0] === 'llm.usage' && args[1] === 'llm-usage') paidUsage.push(args[2]);
        return originalLog.apply(debug, args);
      };
      try {
        logAgentTurnUsage(null, { inputTokens: 1000000, outputTokens: 1000000 }, { providerName: 'openrouter', requestedModel: model });
        logAgentTurnUsage(null, { inputTokens: 1000000, outputTokens: 1000000, reportedCostUsd: 0.42 }, { providerName: 'openrouter', requestedModel: model });
      } finally { debug.log = originalLog; }
      const paidRows = existsSync(ledger) ? readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
      const rejected = await unionCase(join(ctx.universeRoot, 'mismatch'), true);
      const accepted = await unionCase(join(ctx.universeRoot, 'matching'), false);
      const failures: string[] = [];
      const check = (part: string, expected: unknown, observed: unknown) => { if (JSON.stringify(expected) !== JSON.stringify(observed)) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`); };
      check('F1', ['other-model', 'other-model'], [noId.task.answeredBy?.at(-1)?.model, noId.usage.at(-1)?.model]);
      check('E1-matching', ['done', model, model], [matching.task.state, matching.task.answeredBy?.at(-1)?.model, matching.usage.at(-1)?.model]);
      check('F2', [3, model], [repeat.calls, repeat.task.answeredBy?.at(-1)?.model]);
      check('F3', null, unknown.usage.at(-1)?.model);
      check('F3-cost', ['requested', 'included', model], [unknown.usage.at(-1)?.costModel, unknown.usage.at(-1)?.cost?.kind, unknown.usage.at(-1)?.cost?.model]);
      check('F3-meter', [model, 11, 7], [unknownRows.find(row => row.event === 'alloc.reserve')?.resource?.model, unknownRows.find(row => row.event === 'alloc.release')?.usage?.inputTokens, unknownRows.find(row => row.event === 'alloc.release')?.usage?.outputTokens]);
      check('C1-estimate', [null, 'requested', model, true, model, true], [paidUsage[0]?.model, paidUsage[0]?.costModel, paidUsage[0]?.cost?.model, paidUsage[0]?.cost?.usd > 0, paidRows.filter(row => row.event === 'alloc.reserve').at(-2)?.resource?.model, paidRows.filter(row => row.event === 'alloc.release').at(-2)?.usage?.usd > 0]);
      check('C1-paid', [null, 'requested', 'actual', model, 0.42], [paidUsage.at(-1)?.model, paidUsage.at(-1)?.costModel, paidUsage.at(-1)?.cost?.kind, paidUsage.at(-1)?.cost?.model, paidUsage.at(-1)?.cost?.usd]);
      check('C1-paid-meter', [model, 0.42], [paidRows.filter(row => row.event === 'alloc.reserve').at(-1)?.resource?.model, paidRows.filter(row => row.event === 'alloc.release').at(-1)?.usage?.usd]);
      check('C1-U1-rejection', [false, 'FAIL', 0, true], [rejected.result.ok, rejected.receipt.status, rejected.prs, String(rejected.receipt.failure).includes(`selected ${model}, answered other-model`)]);
      check('C1-U1-answer', true, rejected.observed.some(row => row.answer === 'other-model' && row.usage === 'other-model'));
      check('E1-union', [true, 'PASS', 1, 5, true, true], [accepted.result.ok, accepted.receipt.status, accepted.prs, accepted.receipt.verbs.length, accepted.receipt.verbs.every((v: any) => v.ok && v.brain === model && v.brainMeasured), accepted.receipt.members.every((v: any) => v.brain === model && v.brainMeasured)]);
      check('E1-observed', true, accepted.observed.length === 5 && accepted.observed.every(row => row.answer === model && row.usage === model));
      if (failures.length) throw new Error(failures.join('\u2028'));
      return { ok: true };
    } finally {
      if (externalLedgerDir) rmSync(externalLedgerDir, { recursive: true, force: true });
      for (const k of env) if (kept[k] === undefined) delete process.env[k]; else process.env[k] = kept[k];
      if (before === undefined) resetElanousConfigDir(); else setElanousConfigDir(before, source);
    }
  },
}];
