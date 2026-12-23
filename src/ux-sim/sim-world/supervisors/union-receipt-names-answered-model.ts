import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { captainCodeStart } from '../../../kit/elan-organ/captain-code.js';
import { runUnionImplementation } from '../../../kit/elan-organ/union-impl.js';
import type { ElanBrain } from '../../../kit/elan-organ/brain.js';
import { AgentRegistry } from '../../../agent/registry.js';
import { runAgent } from '../../../agent/runner.js';
import { debug } from '../../../debug/log.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { CODEX_DEFAULT_MODEL, getProviderForConfig } from '../../../llm.js';
import { saveTokens } from '../../../oauth/store.js';
import type { UserConfig } from '../../../user-config/types.js';
import { withRealProviderFakeFetchDevice } from '../../fake-fetch.js';
import type { SimWorldScenario } from '../types.js';

// Only the wire and the hop to the other host are synthetic: the provider, the subagent runner that keeps who answered, the captain, the
// union and the receipt writer are real. The fake wire says a model; nothing in this scene hands that name on.
const url = 'https://chatgpt.com/backend-api/codex/responses';
const base = 'a'.repeat(40);
const ENV = ['CODEX_HOME', 'ELANOUS_CODEX_ACCOUNT_HOME', 'ELANOUS_CODEX_ACCOUNT', 'ELANOUS_REMOTE_CODEX_ACCESS_ONLY', 'ELANOUS_RUN_ID'];
const hosts = ['sim-east', 'sim-west', 'sim-north'];
const model = CODEX_DEFAULT_MODEL;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UNION-RECEIPT-NAMES-ANSWERED-MODEL',
  title: 'Receipt records the model named by the response',
  async run(ctx) {
    const before = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource(), config = join(ctx.universeRoot, 'config');
    const kept = Object.fromEntries(ENV.map(k => [k, process.env[k]]));
    try {
      setElanousConfigDir(config);
      for (const k of ENV) delete process.env[k];
      // The body signs in as an account that exists only in this universe, so no account of the host is asked or judged.
      process.env.CODEX_HOME = process.env.ELANOUS_CODEX_ACCOUNT_HOME = join(ctx.universeRoot, 'codex-home');
      process.env.ELANOUS_CODEX_ACCOUNT = 'fixture';
      saveTokens('openai-codex:fixture', { accessToken: 'fixture-access', refreshToken: 'fixture-refresh', expiresAt: Date.now() + 3_600_000, tokenType: 'Bearer' }, { authMode: 'chatgpt', mirrorCodex: false }, join(config, 'auth.json'));
      return await scene(ctx);
    } finally {
      for (const k of ENV) if (kept[k] === undefined) delete process.env[k]; else process.env[k] = kept[k];
      if (before === undefined) resetElanousConfigDir(); else setElanousConfigDir(before, source);
    }
  },
}];

/** One body: the real runner over the real provider. `says` = the model each request is answered by, null = the wire breaks after that name. */
async function body(says: readonly (string | undefined)[], broken: number) {
  const wire = (n: number): string => {
    const name = says[Math.min(n, says.length - 1)];
    const created = { type: 'response.created', response: { id: `response-${n}`, ...(name ? { model: name } : {}) } };
    return (n < broken ? [created, { type: 'response.output_text.delta', delta: 'half' }, { type: 'response.failed', response: { error: { message: 'socket hang up' } } }]
      : [created, { type: 'response.output_text.delta', delta: 'answer' }, { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 11, output_tokens: 7 } } }]).map(e => `data: ${JSON.stringify(e)}\n\n`).join('');
  };
  const task = new AgentRegistry().register({ name: 'member', systemPrompt: 'Answer the fixture.' }, 'Answer.');
  let asked = 0;
  const priced: { model: string; tokens: number | null }[] = [], log = debug.log;   // the usage rows of this body, as the product writes them
  debug.log = (...row: Parameters<typeof log>) => {
    const data = row[2] as { model?: string; outputTokens?: number } | undefined;
    if (row[0] === 'llm.usage' && row[1] === 'llm-usage') priced.push({ model: String(data?.model), tokens: data?.outputTokens ?? null });
    return log.apply(debug, row);
  };
  try { await withRealProviderFakeFetchDevice([{ url, method: 'POST', response: () => new Response(wire(asked++), { status: 200, headers: { 'content-type': 'text/event-stream' } }) }], async () => {
    const provider = getProviderForConfig({ llm: { provider: 'openai-codex', model } } as unknown as UserConfig);
    for await (const _ of runAgent(task, { provider, maxTurns: 1 })) { /* the real runner writes who answered */ }
  }); } finally { debug.log = log; }
  return { task, asked, priced };
}

const scene = async (ctx: Parameters<SimWorldScenario['run']>[0]): ReturnType<SimWorldScenario['run']> => {
    // Who the runner says answered, before any union: the wire's name, nothing invented, and the last one after a break.
    for (const [says, broken, last] of [[['other-model'], 0, 'other-model'], [['other-model', model], 1, model], [[model, 'other-model'], 1, 'other-model'], [[undefined], 0, null]] as const) {
      const { task, asked, priced } = await body(says, broken);
      ctx.recorder.event('union.body-answered', { says, asked, answeredBy: task.answeredBy ?? null, state: task.state });
      assert.deepEqual([asked, task.answeredBy?.at(-1)?.model], [broken + 1, last], JSON.stringify([says, task.answeredBy, task.state, task.error]));
      // The usage rows name the same models: a broken answer too, its tokens unknown. An answer without a name counts on the model that was asked.
      assert.deepEqual(priced, says.map((m, i) => ({ model: m ?? model, tokens: i < broken ? null : 7 })), JSON.stringify([says, priced]));
    }
    for (const mode of ['matching', 'dated', 'mismatch', 'smaller', 'missing', 'other-then-right', 'right-then-other'] as const) {
      let head = base, serial = 0, prs = 0, clock = 0;
      const deliveries = new Map<string, string>();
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
          const research = unit.goal.includes(': research.');
          const responseModel = mode === 'dated' ? `${model}-20261201` : research && mode === 'mismatch' ? 'other-model' : research && mode === 'smaller' ? `${model}-mini` : research && mode === 'missing' ? undefined : model;
          const { task } = await body(research && mode === 'other-then-right' ? ['other-model', model] : research && mode === 'right-then-other' ? [model, 'other-model'] : [responseModel],
            research && mode.includes('-then-') ? 1 : 0);
          const sha = (++serial).toString(16).padStart(40, '0');
          deliveries.set(`refs/heads/${unit.branch}`, sha);
          const provider = unit.goal.includes(': review.') ? 'fixture-reviewer' : 'fixture-maker';
          return { state: 'finished', envelope: { id: String(serial), goal: unit.goal, lane: '', workerId: String(serial), left: [], state: 'done', summary: 'done', pid: serial,
            measurement: { driver: 'child-harness', rss_mb: 1024, minutes: 60, source: 'synthetic' },
            answeredBy: (task.answeredBy ?? []).map(b => ({ ...b, provider })), selectedBrain: { name: model, model, provider, billing: 'subscription' },
            code: { kind: 'CODE', branch: unit.branch!, base: unit.base!, head: sha, files: ['change.ts'], tests: { head: sha, command: 'bun test change.test.ts', exitCode: 0, receipt: 'PASS' } } } };
        } },
      });
      const root = join(ctx.universeRoot, mode);
      const result = await runUnionImplementation(root, 'fixture-cell', 'Union change', {
        git, start, hosts: () => hosts, clock: { now: () => clock, wait: async ms => { clock += ms; await Bun.sleep(0); } },
        decompose: async () => ['research', 'make', 'make', 'verify', 'review'].map((role, i) => ({ id: `u${i}`, role, goal: `${role} ${i}` })),
        brain: () => ({ family: 'fixture', model, route: 'fixture-route' } as ElanBrain),
        door: { async open(_need, _brain, launch) { const handle = await launch(); return 'refused' in handle ? handle : { body: handle.elan, host: handle.host, handle }; }, release() {} },
        pr: async () => { prs++; return 42; }, autopsy: async () => 'retry',
        accept: async (pr, pin) => ({ pr, head: pin, url: 'https://example.invalid/pull/42', checks: 'green', landed: false }),
      }, `answered-${mode}`);
      // A dated name is the same model; a smaller one or another one is not.
      const passes = mode === 'matching' || mode === 'dated' || mode === 'other-then-right', named = mode === 'dated' ? `${model}-20261201` : model;
      const receipt = JSON.parse(readFileSync(join(root, 'union-receipts.jsonl'), 'utf8').trim());
      assert.equal(receipt.status, passes ? 'PASS' : 'FAIL', `${mode} ${receipt.failure}`);
      assert.equal(result.ok, passes);
      if (passes) {
        assert.equal(prs, 1);
        assert.equal(receipt.verbs.length, 5);
        assert.ok(receipt.verbs.every((v: { ok: boolean; brain: string; brainMeasured: boolean }) => v.ok && v.brain === named && v.brainMeasured === true));
        assert.ok(receipt.members.every((v: { brain: string; brainMeasured: boolean }) => v.brain === named && v.brainMeasured === true));
      } else {
        assert.equal(prs, 0);
        assert.ok(!receipt.verbs.some((v: { unit: string; ok: boolean }) => v.unit === 'u0' && v.ok));
        assert.match(receipt.failure, mode === 'mismatch' || mode === 'right-then-other' ? new RegExp(`Member model mismatch: selected ${model}, answered other-model`) : mode === 'smaller' ? new RegExp(`selected ${model}, answered ${model}-mini`) : /did not say which model answered/);
      }
      ctx.recorder.event('union.answered-model', { mode, status: receipt.status, failure: receipt.failure ?? null });
    }
    return { ok: true };
};
