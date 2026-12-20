// TOOL-UPDATE-PLAN-NOT-CALLABLE — ACP claude calls update_plan as mcp__elanous__UpdatePlan.
// tools/list only keeps catalog host 'mcp'. Without that host the schema can still be described,
// but the call is «No such tool available». Repair off (host without mcp) must stay RED.
import { findNativeTool } from '../../../native-tool-catalog.js';
import { handleMcpRequest } from '../../../mcp/server.js';
import { _resetPlanStateForTesting, getPlanState } from '../../../code-edit/plan-tool.js';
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

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TOOL-UPDATE-PLAN-NOT-CALLABLE',
  title: 'update_plan is listed and callable on the MCP surface, and hidden when host drops mcp',
  async run(ctx) {
    const catalog = findNativeTool('update_plan');
    const host = catalog?.host ?? [];
    const listed = await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const names = ((listed.result as { tools?: Array<{ name: string }> } | undefined)?.tools ?? []).map((tool) => tool.name);
    const live = await probeUpdatePlanMcp(host);
    const broken = await probeUpdatePlanMcp(host.filter((item) => item !== 'mcp'));
    const ok = host.includes('mcp')
      && names.includes('update_plan')
      && live.listed && live.called
      && !broken.listed && !broken.called;
    const result = { host, listed: names.includes('update_plan'), live, broken };
    ctx.recorder.event('tool-update-plan-not-callable', result);
    return ok
      ? { ok: true }
      : simWorldFailure(JSON.stringify(result), 'update_plan missing from MCP tools/list or tools/call');
  },
}];
