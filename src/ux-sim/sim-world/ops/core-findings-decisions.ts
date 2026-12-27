import { strict as assert } from 'node:assert';
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { LEDGER_TTL_MS, readLocalLlmPolicyEvents, resetLlmDecisionCache } from '../../../kit/resource-facts/llm-decide.js';
import { readResourceLedger, resetResourceLedgerCache } from '../../../resource-ledger/resource-ledger.js';
import { resetLedgerKindCache } from '../../../resource-ledger/kind-reader.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { DecisionCardService, type CardView } from '../../../decisions/decision-cards.js';
import { buildCliConfirmRaise, checkCliConfirmItems, loadCliConfirmPolicy } from '../../../decisions/cli-oob-confirm.js';
import { AgentRegistry } from '../../../agent/registry.js';
import { runAgent } from '../../../agent/runner.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { captainCodeStart } from '../../../kit/elan-organ/captain-code.js';
import { runUnionImplementation } from '../../../kit/elan-organ/union-impl.js';
import type { ElanBrain } from '../../../kit/elan-organ/brain.js';
import { CODEX_DEFAULT_MODEL, getProviderForConfig } from '../../../llm.js';
import { saveTokens } from '../../../oauth/store.js';
import type { UserConfig } from '../../../user-config/types.js';
import { withRealProviderFakeFetchDevice } from '../../fake-fetch.js';
import { simWorldScenarios as immuneStaleSweepScenarios } from './immune-decision-card-stale-sweep.js';
import { simWorldScenarios as ledgerKindReaderScenarios } from './ledger-kind-reader.js';
import { simWorldScenarios as unionReceiptScenarios } from '../supervisors/union-receipt-names-answered-model.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-DECISIONS', title: 'Expired CLI confirmation closure retries',
  async run(ctx) {
    let time = Date.parse('2026-12-12T00:00:00Z');
    const now = () => new Date(time);
    const ledger = new DecisionLedger({ stateDir: ctx.universeRoot, now, resolveVersion: () => ({ released: '0.4.12', dev: '0.4.13-dev.0' }) as never });
    const sent: CardView[] = []; const edits: CardView[] = [];
    let failures = 0;
    const service = new DecisionCardService({ ledger, now, signer: null, ownerIds: ['111'], transport: {
      platform: 'telegram', ownerChats: async () => ['111'],
      send: async (chat, view) => { sent.push(view); return { chat, message: String(sent.length) }; },
      edit: async (_ref, view) => { if (failures > 0) { failures--; throw new Error('offline'); } edits.push(view); },
      notify: async () => {},
    } });
    const target = ledger.raise({ title: 'Synthetic security decision', category: 'security', scqa: { s: 'Approval needed', c: 'Awaiting owner' },
      options: [{ key: 'a', label: 'Yes', consequence: 'Proceed' }, { key: 'b', label: 'No', consequence: 'Stop' }],
      recommendation: { option: 'a', why: 'Recommended' }, raisedBy: { agent: 'fixture' } });
    const items = [{ id: target.id, choice: 'a' }]; const policy = loadCliConfirmPolicy();
    const card = ledger.raise(buildCliConfirmRaise(items, checkCliConfirmItems(items, id => ledger.show(id), policy),
      { agent: 'fixture', host: 'fixture', ssh: false, tty: true, now: now(), req: 'abcdef012345' }, policy).input);
    await service.tick();
    const yes = sent.find(view => view.text.includes(card.id))!.buttons.flat().find(b => /:a:n/.test(b.data))!.data;
    const first = await service.tap('111', yes, { chatId: '111' });
    assert.equal(first.kind, 'confirm');
    if (first.kind !== 'confirm') throw new Error('confirmation missing');
    time += 11 * 60_000;
    failures = 2;
    assert.equal((await service.tap('111', first.view.buttons[0]![0]!.data, { chatId: '111' })).kind, 'closed');
    assert.equal(ledger.show(card.id).status, 'withdrawn');
    assert.equal((await service.tick()).closed, 0);
    assert.equal((await service.tick()).closed, 1);
    assert.equal(edits.filter(view => view.text.includes(card.id) && view.buttons.length === 0).length, 1);
    assert.equal(ledger.show(target.id).status, 'open');
    const path = join(ctx.universeRoot, 'policy-events.jsonl');
    const prior = process.env.RESOURCE_FACTS_LEDGER;
    process.env.RESOURCE_FACTS_LEDGER = path;
    resetLlmDecisionCache(); resetLedgerKindCache(); resetResourceLedgerCache();
    try {
      const at = '2026-12-23T00:00:00.000Z';
      const filler = (id: string) => JSON.stringify({ event: 'lease-heartbeat', at, id: id + 'x'.repeat(300), heartbeatAt: at }) + '\n';
      const row = (id: string) => JSON.stringify({ event: 'llm-override', at, by: 'OP', op: 'clear', id, why: 'fixture' }) + '\n';
      const head = filler('head'); const tail = filler('tail');
      writeFileSync(path, head + row('old') + tail);
      assert.equal((readLocalLlmPolicyEvents(0).events[0] as { id?: string })?.id, 'old');
      const inode = statSync(path).ino;
      writeFileSync(path, head + row('new') + tail + filler('append'));
      assert.equal(statSync(path).ino, inode);
      const rewritten = readLocalLlmPolicyEvents(LEDGER_TTL_MS + 1);
      assert.equal(rewritten.warning, null);
      assert.equal((rewritten.events[0] as { id?: string })?.id, 'new');
      resetResourceLedgerCache();
      assert.deepEqual(rewritten.events, readResourceLedger(path).filter(e => e.event === 'llm-override' || e.event === 'llm-state'));
      appendFileSync(path, '{"nested":{"event":"llm-override"},"event":"lease-heartbeat","bad":\n');
      const unrelated = readLocalLlmPolicyEvents(2 * LEDGER_TTL_MS + 2);
      assert.equal(unrelated.warning, null);
      assert.equal((unrelated.events[0] as { id?: string })?.id, 'new');
      appendFileSync(path, '{"event":"llm\\u002doverride","bad":\n');
      const broken = readLocalLlmPolicyEvents(3 * LEDGER_TTL_MS + 3);
      assert.match(broken.warning ?? '', /ledger unreadable.*last good read/);
      assert.deepEqual(broken.events, unrelated.events);
    } finally {
      if (prior === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = prior;
      resetLlmDecisionCache(); resetLedgerKindCache(); resetResourceLedgerCache();
    }

    // C3: A->B->A across tool rounds passes the final A to both the receipt and the mismatch decision.
    const codexUrl = 'https://chatgpt.com/backend-api/codex/responses';
    const baseSha = 'a'.repeat(40);
    const codexEnv = ['CODEX_HOME', 'ELANOUS_CODEX_ACCOUNT_HOME', 'ELANOUS_CODEX_ACCOUNT', 'ELANOUS_REMOTE_CODEX_ACCESS_ONLY', 'ELANOUS_RUN_ID'] as const;
    const hostsForSequence = ['sim-east', 'sim-west', 'sim-north'] as const;
    const selected = CODEX_DEFAULT_MODEL;
    const beforeDir = getElanousConfigDirOverride();
    const beforeSource = getElanousConfigDirOverrideSource();
    const keptEnv = Object.fromEntries(codexEnv.map(k => [k, process.env[k]]));
    const c3Config = join(ctx.universeRoot, 'c3-config');
    try {
      setElanousConfigDir(c3Config);
      for (const k of codexEnv) delete process.env[k];
      process.env.CODEX_HOME = process.env.ELANOUS_CODEX_ACCOUNT_HOME = join(ctx.universeRoot, 'c3-codex-home');
      process.env.ELANOUS_CODEX_ACCOUNT = 'fixture';
      saveTokens('openai-codex:fixture', { accessToken: 'fixture-access', refreshToken: 'fixture-refresh', expiresAt: Date.now() + 3_600_000, tokenType: 'Bearer' }, { authMode: 'chatgpt', mirrorCodex: false }, join(c3Config, 'auth.json'));

      const bodyToolRounds = async (says: readonly string[]) => {
        const wire = (n: number): string => {
          const name = says[Math.min(n, says.length - 1)];
          const created = { type: 'response.created', response: { id: `response-round-${n}`, model: name } };
          const isFinal = n >= says.length - 1;
          const items = isFinal
            ? [created, { type: 'response.output_text.delta', delta: 'answer' }, { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 11, output_tokens: 7 } } }]
            : [created, { type: 'response.output_item.done', item: { type: 'function_call', id: `call_${n}`, call_id: `call_${n}`, name: 'Read', arguments: '{}' } }, { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 11, output_tokens: 7 } } }];
          return items.map(e => `data: ${JSON.stringify(e)}\n\n`).join('');
        };
        const task = new AgentRegistry().register({ name: 'member', systemPrompt: 'Answer the fixture.' }, 'Answer.');
        let asked = 0;
        await withRealProviderFakeFetchDevice([{ url: codexUrl, method: 'POST', response: () => new Response(wire(asked++), { status: 200, headers: { 'content-type': 'text/event-stream' } }) }], async () => {
          const provider = getProviderForConfig({ llm: { provider: 'openai-codex', model: selected } } as unknown as UserConfig);
          for await (const _ of runAgent(task, {
            provider,
            maxTurns: says.length,
            tools: [{ name: 'Read', description: 'Read fixture', parameters: { type: 'object', properties: {} } }],
            dispatchTool: async () => 'ok',
          })) { /* runner records answeredBy across tool rounds */ }
        });
        return { task, asked };
      };

      for (const [label, says, expectPass] of [
        ['a-b-a-pass', [selected, 'other-model', selected], true],
        ['a-b-a-mismatch', ['other-model', selected, 'other-model'], false],
      ] as const) {
        const direct = await bodyToolRounds(says);
        assert.equal(direct.asked, says.length, `${label}: expected all tool rounds to execute`);
        assert.deepEqual(direct.task.answeredBy?.map(b => b.model), [...says], `${label}: expected A->B->A answeredBy sequence`);

        let head = baseSha, serial = 0, prs = 0, clock = 0, repeatedRan = false;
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
          code: () => true, source: () => ({ branch: 'fixture-union', base: baseSha }), localHost: 'sim-captain', git,
          room: () => ({ slots: Object.fromEntries(hostsForSequence.map(host => [host, 5])), skipped: [] }), sleep: async () => {},
          remote: { leaseMs: 1, ready: async () => true, async run(_host, unit) {
            const repeated = unit.goal.includes(': research.');
            if (repeated) repeatedRan = true;
            const run = await bodyToolRounds(repeated ? says : [selected]);
            const sha = (++serial).toString(16).padStart(40, '0');
            deliveries.set(`refs/heads/${unit.branch}`, sha);
            const provider = unit.goal.includes(': review.') ? 'fixture-reviewer' : 'fixture-maker';
            return { state: 'finished', envelope: { id: String(serial), goal: unit.goal, lane: '', workerId: String(serial), left: [], state: 'done', summary: 'done', pid: serial,
              measurement: { driver: 'child-harness', rss_mb: 1024, minutes: 60, source: 'synthetic' },
              answeredBy: (run.task.answeredBy ?? []).map(b => ({ ...b, provider })), selectedBrain: { name: selected, model: selected, provider, billing: 'subscription' },
              code: { kind: 'CODE', branch: unit.branch!, base: unit.base!, head: sha, files: ['change.ts'], tests: { head: sha, command: 'bun test change.test.ts', exitCode: 0, receipt: 'PASS' } } } };
          } },
        });
        const root = join(ctx.universeRoot, `c3-${label}`);
        const result = await runUnionImplementation(root, 'fixture-cell', 'Union change', {
          git, start, hosts: () => [...hostsForSequence], clock: { now: () => clock, wait: async ms => { clock += ms; await Bun.sleep(0); } },
          decompose: async () => ['research', 'make', 'make', 'verify', 'review'].map((role, i) => ({ id: `u${i}`, role, goal: `${role} ${i}` })),
          brain: () => ({ family: 'fixture', model: selected, route: 'fixture-route' } as ElanBrain),
          door: { async open(_need, _brain, launch) { const handle = await launch(); return 'refused' in handle ? handle : { body: handle.elan, host: handle.host, handle }; }, release() {} },
          pr: async () => { prs++; return 42; }, autopsy: async () => 'retry',
          accept: async (pr, pin) => ({ pr, head: pin, url: 'https://example.invalid/pull/42', mergeSha: 'b'.repeat(40), checks: 'green', landed: true }),
        }, `c3-${label}`);
        const receipt = JSON.parse(readFileSync(join(root, 'union-receipts.jsonl'), 'utf8').trim());
        assert.equal(repeatedRan, true, `${label}: expected research unit to run tool rounds`);
        assert.equal(result.ok, expectPass, `${label}: union result (${receipt.failure ?? 'no failure'})`);
        assert.equal(receipt.status, expectPass ? 'PASS' : 'FAIL', `${label}: union receipt status`);
        if (expectPass) {
          assert.equal(prs, 1, `${label}: expected PR opened`);
          assert.equal(receipt.verbs.every((v: { ok: boolean; brain: string; brainMeasured: boolean }) => v.ok && v.brain === selected && v.brainMeasured), true);
          assert.equal(receipt.members.every((m: { brain: string; brainMeasured: boolean }) => m.brain === selected && m.brainMeasured), true);
        } else {
          assert.equal(prs, 0, `${label}: expected no PR on mismatch`);
          assert.match(String(receipt.failure ?? ''), new RegExp(`Member model mismatch: selected ${selected}, answered other-model`));
        }
      }
    } finally {
      for (const k of codexEnv) if (keptEnv[k] === undefined) delete process.env[k]; else process.env[k] = keptEnv[k];
      if (beforeDir === undefined) resetElanousConfigDir(); else setElanousConfigDir(beforeDir, beforeSource);
    }

    // E1: The three existing scenes retain their previous checks and allow nothing additional.
    const repoRoot = resolve(import.meta.dir, '../../../..');
    for (const [expectPath, id] of [
      ['src/ux-sim/worlds/expect/ops/immune-decision-card-stale-sweep.json', 'ops/IMMUNE-DECISION-CARD-STALE-SWEEP'],
      ['src/ux-sim/worlds/expect/ops/LEDGER-KIND-READER.json', 'ops/LEDGER-KIND-READER'],
      ['src/ux-sim/worlds/expect/supervisors/union-receipt-names-answered-model.json', 'supervisors/UNION-RECEIPT-NAMES-ANSWERED-MODEL'],
    ] as const) {
      const expectDoc = JSON.parse(readFileSync(join(repoRoot, expectPath), 'utf8')) as { entries?: Record<string, { expect?: string }> };
      assert.equal(expectDoc.entries?.[id]?.expect, 'green', `${id} must remain pinned green`);
    }
    const immuneSrc = readFileSync(join(repoRoot, 'src/ux-sim/sim-world/ops/immune-decision-card-stale-sweep.ts'), 'utf8');
    assert.ok(immuneSrc.includes("proveStaleSweep(ctx.universeRoot, 'GOAL-IMMUNE-DECISION-CARD-STALE-SWEEP-PROOF')"));
    const ledgerSrc = readFileSync(join(repoRoot, 'src/ux-sim/sim-world/ops/ledger-kind-reader.ts'), 'utf8');
    assert.ok(ledgerSrc.includes('readLocalLlmPolicyEvents') && ledgerSrc.includes('readResourceLedger') && ledgerSrc.includes('heldBytes'));
    const unionSrc = readFileSync(join(repoRoot, 'src/ux-sim/sim-world/supervisors/union-receipt-names-answered-model.ts'), 'utf8');
    assert.ok(unionSrc.includes('runAgent') && unionSrc.includes('runUnionImplementation') && unionSrc.includes('Member model mismatch'));
    for (const [name, scenario] of [
      ['e1-immune', immuneStaleSweepScenarios[0]!],
      ['e1-ledger', ledgerKindReaderScenarios[0]!],
    ] as const) {
      const subRoot = join(ctx.universeRoot, name);
      mkdirSync(subRoot, { recursive: true });
      const outcome = await scenario.run({ ...ctx, universeRoot: subRoot });
      assert.deepEqual(outcome, { ok: true }, `${name} must remain green`);
    }
    return { ok: true };
  },
}];
