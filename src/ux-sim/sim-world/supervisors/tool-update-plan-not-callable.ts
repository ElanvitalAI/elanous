// TOOL-UPDATE-PLAN-NOT-CALLABLE — ACP claude calls update_plan as mcp__elanous__UpdatePlan.
// tools/list only keeps catalog host 'mcp'. Without that host the schema can still be described,
// but the call is «No such tool available». Repair off (host without mcp / no alias) must stay RED.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { AcpBackendSpec } from '../../../acp/backend-registry.js';
import { AcpAgent } from '../../../acp/client.js';
import { _resetPlanStateForTesting, buildUpdatePlanTool, dispatchUpdatePlan, getPlanState } from '../../../code-edit/plan-tool.js';
import type { LLMMessage } from '../../../llm.js';
import type { LLMToolSpec } from '../../../llm/tool-spec.js';
import { ACP_LLM_BACKENDS } from '../../../llm/acp-llm/backends.js';
import { AcpLlmPool, defaultPoolPolicy } from '../../../llm/acp-llm/pool.js';
import { makeAcpLlmProvider } from '../../../llm/acp-llm/provider.js';
import { handleMcpRequest } from '../../../mcp/server.js';
import { findNativeTool } from '../../../native-tool-catalog.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldFailure } from '../types.js';

export interface UpdatePlanMcpProbe {
  readonly listed: boolean;
  readonly called: boolean;
  readonly statuses: readonly string[];
}

export async function probeUpdatePlanMcp(host: readonly string[]): Promise<UpdatePlanMcpProbe> {
  const listed = host.includes('mcp');
  if (!listed) return { listed: false, called: false, statuses: [] };
  _resetPlanStateForTesting();
  const called = await handleMcpRequest({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: {
      name: 'update_plan',
      arguments: {
        plan: [
          { step: 'expose the tool', status: 'completed' },
          { step: 'call it', status: 'in_progress' },
        ],
      },
    },
  });
  const statuses = getPlanState().steps.map((step) => step.status);
  _resetPlanStateForTesting();
  return { listed: true, called: called.error === undefined && statuses.join(',') === 'completed,in_progress', statuses };
}

const FAKE_ACP_SPEC: AcpBackendSpec = {
  id: 'fake-acp-llm',
  label: 'fake ACP LLM server (test only)',
  command: 'bun',
  args: [join(import.meta.dir, '../../../../test/fixtures/fake-acp-llm-server.ts')],
  npmPackage: '',
  npmVersion: '',
  transport: 'acp',
};

async function runAcpSessionTurn(
  provider: ReturnType<typeof makeAcpLlmProvider>,
  prompt: string,
  tools: readonly LLMToolSpec[],
  onToolCall: (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError?: boolean }>,
): Promise<string> {
  const messages: LLMMessage[] = [{ role: 'user', content: prompt }];
  for (let round = 0; round < 3; round++) {
    let text = '';
    const calls: Array<{ id: string; name: string; args: Record<string, unknown> }> = [];
    if (!provider.streamChat) throw new Error('ACP provider missing streamChat');
    for await (const ev of provider.streamChat(messages, { model: 'claude:sonnet', tools: [...tools] })) {
      if (ev.type === 'text') text += ev.delta;
      if (ev.type === 'tool_call') calls.push({ id: ev.id, name: ev.name, args: ev.args });
    }
    if (!calls.length) return text;
    messages.push({
      role: 'assistant',
      content: calls.map((c) => ({ type: 'tool_use' as const, id: c.id, name: c.name, input: c.args })),
    });
    const results = await Promise.all(calls.map(async (c) => {
      const r = await onToolCall(c.name, c.args);
      return { type: 'tool_result' as const, tool_use_id: c.id, content: r.text, ...(r.isError ? { isError: true } : {}) };
    }));
    messages.push({ role: 'user', content: results });
  }
  throw new Error('ACP session exceeded max tool rounds');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TOOL-UPDATE-PLAN-NOT-CALLABLE',
  title: 'update_plan is listed and callable on the MCP surface and ACP session (mcp__elanous__UpdatePlan)',
  async run(ctx) {
    const stateDir = join(ctx.universeRoot, 'acp-state');
    mkdirSync(stateDir, { recursive: true });
    const base = ACP_LLM_BACKENDS.claude;
    const profile = { ...base, spec: async () => FAKE_ACP_SPEC, mcp: { ...base.mcp, transports: ['http' as const] } };
    const pool = new AcpLlmPool(profile, {
      createAgent: (opts) => new AcpAgent(opts),
      policy: { ...defaultPoolPolicy(16 * 1024 ** 3), startProbeMs: 5_000, sessionOpenMs: 5_000, stopGraceMs: 300 },
      env: { FAKE_ACP_LLM_STATE: stateDir, FAKE_ACP_LLM_FLAVOR: 'claude' },
      readRssMb: async () => 100,
    });
    const provider = makeAcpLlmProvider('claude', { pool, installed: () => true });

    try {
      // Preserved MCP surface checks
      const catalog = findNativeTool('update_plan');
      const host = catalog?.host ?? [];
      const listed = await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
      const names = ((listed.result as { tools?: Array<{ name: string }> } | undefined)?.tools ?? []).map((tool) => tool.name);
      const live = await probeUpdatePlanMcp(host);
      const broken = await probeUpdatePlanMcp(host.filter((item) => item !== 'mcp'));
      assert.ok(host.includes('mcp'), 'native catalog host must include mcp');
      assert.ok(names.includes('update_plan'), 'MCP tools/list must include update_plan');
      assert.ok(live.listed && live.called, 'probeUpdatePlanMcp(host) must succeed');
      assert.ok(!broken.listed && !broken.called, 'probeUpdatePlanMcp without mcp must not list or call');

      // U1: ACP(claude) session with update_plan calls mcp__elanous__UpdatePlan and updates plan state
      _resetPlanStateForTesting();
      const updatePlanSpec = buildUpdatePlanTool();
      const validPlanArgs = {
        plan: [
          { step: 'expose the tool', status: 'completed' },
          { step: 'call it', status: 'in_progress' },
        ],
      };
      const u1Text = await runAcpSessionTurn(
        provider,
        `MARK:call-mcp:UpdatePlan:${JSON.stringify(validPlanArgs)}`,
        [updatePlanSpec],
        async (name, args) => {
          assert.equal(name, 'UpdatePlan', `expected ACP tool call name UpdatePlan, observed ${name}`);
          const r = await dispatchUpdatePlan(args);
          return { text: r.output, isError: r.state === undefined };
        },
      );
      assert.ok(u1Text.includes('"UpdatePlan"'), `expected UpdatePlan in ACP MCP tools/list, observed ${u1Text}`);
      assert.equal(u1Text.includes('NO TOOL UpdatePlan'), false, `unexpected NO TOOL UpdatePlan: ${u1Text}`);
      assert.equal(u1Text.includes('No such tool available'), false, `unexpected No such tool available: ${u1Text}`);
      assert.deepEqual(
        getPlanState().steps.map((s) => s.status),
        ['completed', 'in_progress'],
        'stored plan state must be updated after mcp__elanous__UpdatePlan call',
      );

      // E1c: empty plan is rejected and previously stored plan state is preserved
      let emptyPlanRejected = false;
      await runAcpSessionTurn(
        provider,
        'MARK:call-mcp:UpdatePlan:{"plan":[]}',
        [updatePlanSpec],
        async (_name, args) => {
          const r = await dispatchUpdatePlan(args);
          emptyPlanRejected = r.state === undefined;
          return { text: r.output, isError: r.state === undefined };
        },
      );
      assert.equal(emptyPlanRejected, true, 'empty plan injection must be rejected');
      assert.deepEqual(
        getPlanState().steps.map((s) => s.status),
        ['completed', 'in_progress'],
        'previously stored plan state must be preserved after empty plan rejection',
      );

      // E1a: ACP session without update_plan does NOT expose UpdatePlan
      const readTool: LLMToolSpec = {
        name: 'Read',
        description: 'Read a file',
        parameters: { type: 'object', properties: {} },
      };
      const noPlanText = await runAcpSessionTurn(
        provider,
        `MARK:call-mcp:UpdatePlan:${JSON.stringify(validPlanArgs)}`,
        [readTool],
        async () => { throw new Error('UpdatePlan handler must not be called when update_plan is absent'); },
      );
      assert.ok(noPlanText.includes('NO TOOL UpdatePlan'), `expected NO TOOL UpdatePlan when update_plan is absent, observed ${noPlanText}`);

      // E1b: explicit UpdatePlan tool is not overwritten by update_plan alias and runs its own handler
      _resetPlanStateForTesting();
      let explicitRuns = 0;
      const explicitUpdatePlan: LLMToolSpec = {
        name: 'UpdatePlan',
        description: 'Explicit custom UpdatePlan handler',
        parameters: { type: 'object', properties: { plan: { type: 'array' } }, required: ['plan'] },
      };
      const explicitText = await runAcpSessionTurn(
        provider,
        `MARK:call-mcp:UpdatePlan:${JSON.stringify(validPlanArgs)}`,
        [updatePlanSpec, explicitUpdatePlan],
        async (name) => {
          assert.equal(name, 'UpdatePlan');
          explicitRuns += 1;
          return { text: 'explicit-handler-ok' };
        },
      );
      assert.equal(explicitRuns, 1, `expected explicit UpdatePlan handler to run once, observed ${explicitRuns}`);
      assert.ok(explicitText.includes('explicit-handler-ok'), `expected explicit handler output, observed ${explicitText}`);
      assert.equal(getPlanState().steps.length, 0, 'alias must not overwrite explicit UpdatePlan handler');

      ctx.recorder.event('tool-update-plan-not-callable', {
        host,
        mcpListed: names.includes('update_plan'),
        acpUpdatePlan: true,
        emptyRejected: emptyPlanRejected,
        explicitPriority: explicitRuns === 1,
      });
      return { ok: true };
    } catch (error) {
      return simWorldFailure('TOOL-UPDATE-PLAN-NOT-CALLABLE failed', String(error));
    } finally {
      _resetPlanStateForTesting();
      await pool.dispose();
    }
  },
}];
