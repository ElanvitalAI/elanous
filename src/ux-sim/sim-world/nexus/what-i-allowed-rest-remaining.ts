// Partial evidence: ACP choice and timeout outcomes through the real approval policy.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createDashboardGraphRouteDispatcher } from '../../../dashboard/plugin-route-adapter.js';
import { emptyGraphCapabilityRegistry } from '../../../graph-runner/capabilities.js';
import { approvalsOf } from '../../../nexus/api/graph-approvals.js';
import { registerApproval } from '../../../nexus/api/workflow-approvals.js';
import { handleWorkflowApprovalApprove, handleWorkflowApprovalReject } from '../../../nexus/api/workflows.js';
import { createEventRulesApi } from '../../../nexus/api/event-rules.js';
import type { NoticeAsk } from '../../../notices/notice-door.js';
import { createAcpSessionApprovalPolicy } from '../../../acp/tool-approval.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { handleDecisions } from '../../../nexus/api/decisions-route.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { ApprovalJourneyLedger, getApprovalJourneyLedger, installApprovalJourneyLedger } from '../../../nexus/api/approval-journey.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WHAT-I-ALLOWED-REST-REMAINING',
  title: 'ACP outcomes and a decision channel remain visible',
  async run(ctx) {
    const previous = getApprovalJourneyLedger();
    try {
      const ledger = new ApprovalJourneyLedger({ dir: join(ctx.universeRoot, 'approval-audit') });
      installApprovalJourneyLedger(ledger);
      const policy = createAcpSessionApprovalPolicy();
      const choice = await policy.resolve('phone', { toolCallId: 'one', toolName: 'Bash' }, async () => 'choice:blue');
      assert.deepEqual(choice, { allowed: true });
      const timeout = await policy.resolve('tablet', { toolCallId: 'two', toolName: 'Write' }, async () => 'timeout');
      assert.deepEqual(timeout, { allowed: false, reason: 'timeout' });
      const empty = await policy.resolve('phone', { toolCallId: 'empty', toolName: 'Write' }, async () => 'choice:');
      assert.deepEqual(empty, { allowed: false, reason: 'error' }, 'an empty choice never approves');
      const rows = ledger.list().filter(row => row.type !== 'approval.requested');
      assert.deepEqual(rows.map(row => [row.type, row.outcome]), [['approval.approved', 'choice:blue'], ['approval.unanswered', 'timeout'], ['approval.unanswered', 'choice:']], 'approval record retains actual choice, timeout and empty answer');
      assert.ok(rows.every(row => typeof row.at === 'number'));
      assert.ok(rows.every(row => row.surface === undefined), 'unknown ACP device is not attributed to PWA');
      const append = ledger.append.bind(ledger);
      ledger.append = () => { throw new Error('audit disk unavailable'); };
      assert.deepEqual(await policy.resolve('phone', { toolCallId: 'failed', toolName: 'Edit' }, async () => 'allow-once'),
        { allowed: false, reason: 'error' }, 'an audit write failure never grants the tool');
      ledger.append = append;
      const workflowRequest = () => new Request('http://localhost/v1/workflows/runs/workflow', { method: 'POST', body: JSON.stringify({ response: 'ship blue' }) });
      const approval = registerApproval('workflow-approved', 'Proceed?');
      ledger.append = () => { throw new Error('audit disk unavailable'); };
      assert.equal((await handleWorkflowApprovalApprove(workflowRequest(), 'workflow-approved', { noAuth: true })).status, 503, 'workflow cannot approve without its audit');
      ledger.append = append;
      assert.equal((await handleWorkflowApprovalApprove(workflowRequest(), 'workflow-approved', { noAuth: true })).status, 200);
      assert.equal(await approval, 'ship blue');
      const rejection = registerApproval('workflow-rejected', 'Proceed?').catch(() => 'rejected');
      assert.equal((await handleWorkflowApprovalReject(workflowRequest(), 'workflow-rejected', { noAuth: true })).status, 200);
      assert.equal(await rejection, 'rejected');
      const decisions = new DecisionLedger({ stateDir: join(ctx.universeRoot, 'decisions'), now: () => new Date('2026-10-04T12:00:00.000Z'), resolveVersion: () => ({ released: null, dev: null, codename: null }) });
      const card = decisions.raise({ title: 'Choose a colour', category: 'other', scqa: { s: 'A choice', c: 'Answer needed' }, options: [{ key: 'a', label: 'Blue', consequence: 'Blue' }, { key: 'b', label: 'Red', consequence: 'Red' }], recommendation: { skipped: true, reason: 'Owner chooses' }, raisedBy: { agent: 'OP' } });
      const deps = { ledger: decisions, authorize: () => true, ownerProof: () => true, federation: true, signer: null, historyRoot: ctx.universeRoot, authenticatedDeviceId: 'desktop-1' };
      let visibleRuns: Array<{ graphId: string; runId: string }> = [];
      const sources = createElanousSources({ root: ctx.universeRoot, configDir: ctx.universeRoot, ledger: decisions,
        approvals: async () => Response.json({ items: approvalsOf(visibleRuns, ctx.universeRoot, ctx.universeRoot) }),
        runner: { store: { list: () => [], onNews: () => () => {} } } } as unknown as Parameters<typeof createElanousSources>[0]);
      for (const graphId of ['example-approval']) {
        const dir = join(ctx.universeRoot, 'graph-runs', graphId);
        mkdirSync(dir, { recursive: true });
        const nodeId = 'ask';
        const state = { graphId, runId: 'waiting', status: 'awaiting-approval', path: [nodeId], nodes: [], executed: 0, input: { version: '0.3.30' },
          pending: { nodeId, message: 'Proceed?', since: '2026-09-29T00:00:00Z', inputSha256: 'f08694eca6870c7c40c4944026b8e76ff441c127f80d885a776131f70f760da4' } };
        writeFileSync(join(dir, 'waiting.json'), JSON.stringify(state));
        visibleRuns = [{ graphId, runId: 'waiting' }];
        const question = (await sources.asks()).find(row => row.key === `g:${graphId}/waiting`);
        assert.ok(question, 'the device receives the graph approval');
        assert.equal(await sources.answer(question, false, 'tablet-1'), 'done');
      }
      let asked: NoticeAsk | undefined;
      const api = createEventRulesApi({ dir: join(ctx.universeRoot, 'rule-store'), root: ctx.universeRoot,
        hands: { notify() {}, keep() {}, async work() { return 'synthetic-job'; }, asks(_rule, _event, ask) { asked = ask; }, answered() {} } });
      try {
        const mine = async (body: unknown) => (await api.owner(new Request('http://localhost/v1/event-rules', { method: 'POST', body: JSON.stringify(body) }))).json() as Promise<any>;
        const made = await mine({ do: 'add', rule: { name: 'Example rule', trigger: 'phone', action: 'work', fields: ['what'], sentence: 'Check status', question: 'Proceed?', target: 'phone' } });
        await mine({ do: 'try', id: made.rule.id }); await mine({ do: 'on', id: made.rule.id });
        assert.equal((await api.eventIn(new Request('http://localhost/v1/event-rules/in', { method: 'POST', headers: { 'x-event-key': made.key }, body: JSON.stringify({ what: 'status' }) }), true)).status, 202);
        const deadline = Date.now() + 10_000;
        while (!asked && Date.now() < deadline) await Bun.sleep(20);
        assert.ok(asked, 'the rule asks for a real owner response');
        visibleRuns = [{ graphId: asked.graphId, runId: asked.runId }];
        const question = (await sources.asks()).find(row => row.key === `g:${asked!.graphId}/${asked!.runId}`);
        assert.ok(question, 'the device receives the rule question');
        assert.equal(await sources.answer(question, false, 'phone-1'), 'done');
      } finally { api.stop(); }
      // A verified classic TUI answer is recorded by the graph runner under its existing actor.
      const tuiGraph = join(ctx.universeRoot, 'tui-approval.yaml');
      writeFileSync(tuiGraph, `apiVersion: elanous.dev/graph/v2\ngraph: { id: tui-history, version: 1.0.0, layer: flow, purpose: Confirm }\nentry: approval\nnodes:\n  - id: approval\n    type: hitl\n    hitl: { options: [{ key: y, exit: approved }, { key: N, exit: rejected, default: true }] }\nedges:\n  - { from: approval, on: outcome, map: { approved: done, rejected: failed } }\nterminal: [done, failed]\n`);
      const dispatch = createDashboardGraphRouteDispatcher({ deps: { root: ctx.universeRoot, capabilityProviders: emptyGraphCapabilityRegistry() } }, async () => true);
      const tuiRun = await dispatch('fixture', 'tui-history', tuiGraph, {}, { surface: 'tui', verifiedOwner: { id: 'owner-1' } });
      assert.equal(tuiRun.status, 'done');
      const answered = await handleDecisions(new Request(`http://localhost/v1/decisions/${card.id}/decide`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ choice: 'a' }) }), deps);
      assert.equal(answered.status, 200);
      const past = await handleDecisions(new Request('http://localhost/v1/decisions?status=decided'), deps);
      const body = await past.json() as { decisions: Array<{ choice: string; via?: string; decidedAt?: string }>; answers: Array<{ kind: string; title: string; outcome: string; response?: string; device: string | null; at: string }> };
      assert.deepEqual(body.answers.map(row => [row.kind, row.outcome, row.device]).sort(), [['approval', 'approved', null], ['approval', 'approved', null], ['approval', 'choice:blue', null], ['approval', 'rejected', null], ['approval', 'rejected', 'tablet-1'], ['decision', 'Blue', 'desktop-1'], ['rule', 'rejected', 'phone-1']], 'owner history retains device identities for graph approval, decision and rule answers');
      assert.ok(body.answers.every(row => Number.isFinite(Date.parse(row.at))), 'each answer has a recorded time');
      assert.equal(body.answers.find(row => row.title === 'workflow-approved')?.response, 'ship blue', 'workflow response text remains visible');
      const tuiAnswer = body.answers.find(row => row.title === 'tui-history / approval');
      assert.ok(tuiAnswer && Number.isFinite(Date.parse(tuiAnswer.at)), 'the TUI answer retains its timestamp');
      assert.deepEqual(body.decisions.map(row => [row.choice, row.via, row.decidedAt]), [['Blue', 'pwa', '2026-10-04T12:00:00.000Z']], 'decision outcome, recorded channel and time are visible to the owner');
      const extra = registerApproval('workflow-later', 'Proceed?');
      assert.equal((await handleWorkflowApprovalApprove(workflowRequest(), 'workflow-later', { noAuth: true })).status, 200);
      await extra;
      const afterApproval = await (await handleDecisions(new Request('http://localhost/v1/decisions?status=decided'), deps)).json() as { decisions: typeof body.decisions };
      assert.deepEqual(afterApproval.decisions, body.decisions, 'adding an approval leaves the previously delivered decisions payload unchanged');
      decisions.raise({ title: 'Choose a scope', category: 'scope', scqa: { s: 'A scope', c: 'Answer needed' }, options: [{ key: 'a', label: 'Narrow', consequence: 'Narrow' }, { key: 'b', label: 'Wide', consequence: 'Wide' }], recommendation: { option: 'a', why: 'Less' }, raisedBy: { agent: 'OP' } });
      visibleRuns = [];
      const ask = (await sources.asks()).find(row => row.title === 'Choose a scope');
      assert.ok(ask, 'the paired device receives the scope question');
      assert.equal(await sources.answer(ask, true, 'fold-1'), 'done');
      const reopened = new DecisionLedger({ stateDir: join(ctx.universeRoot, 'decisions') });
      const afterDevice = await handleDecisions(new Request('http://localhost/v1/decisions?status=decided'), { ...deps, ledger: reopened });
      const history = await afterDevice.json() as { answers: Array<{ title: string; outcome: string; device: string | null; at: string }> };
      const paired = history.answers.find(row => row.title === 'Choose a scope');
      assert.deepEqual(paired && [paired.outcome, paired.device, paired.at], ['Narrow', 'fold-1', '2026-10-04T12:00:00.000Z'], 'paired device decision retains identity and outcome after reload');
      const badClaim = join(ctx.universeRoot, 'graph-runs', 'example-approval', 'broken.json.1.decision.json');
      const nodeId = 'ask';
      writeFileSync(badClaim, JSON.stringify({ decidedBy: 'pwa:bearer-match', decidedAt: '2026-10-04T12:00:00Z', nodeId, decision: 'approved', choice: '' }));
      assert.equal((await handleDecisions(new Request('http://localhost/v1/decisions?status=decided'), deps)).status, 503, 'an empty choice is not a recorded outcome');
      writeFileSync(badClaim, '{broken');
      assert.equal((await handleDecisions(new Request('http://localhost/v1/decisions?status=decided'), deps)).status, 503, 'unreadable history is not an empty successful list');
      return { ok: true } as const;
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { installApprovalJourneyLedger(previous); }
  },
}];
