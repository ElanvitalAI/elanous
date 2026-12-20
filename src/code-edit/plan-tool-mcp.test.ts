// TOOL-UPDATE-PLAN-NOT-CALLABLE — ACP claude calls update_plan as mcp__elanous__UpdatePlan.
// tools/list only includes runtimes whose catalog host contains 'mcp'. Without that host the
// schema can still be described, but the call is «No such tool available».
import { describe, expect, it } from 'bun:test';
import { findNativeTool } from '../native-tool-catalog.js';
import { handleMcpRequest } from '../mcp/server.js';
import { _resetPlanStateForTesting, getPlanState } from './plan-tool.js';

describe('TOOL-UPDATE-PLAN-NOT-CALLABLE', () => {
  it('lists update_plan on the mcp surface and dispatches a plan', async () => {
    expect(findNativeTool('update_plan')?.host).toContain('mcp');
    expect(findNativeTool('UpdatePlan')?.id).toBe('update_plan');

    const listed = await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const tools = (listed.result as { tools?: Array<{ name: string }> } | undefined)?.tools ?? [];
    expect(tools.map((tool) => tool.name)).toContain('update_plan');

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
    expect(called.error).toBeUndefined();
    expect(getPlanState().steps.map((step) => step.status)).toEqual(['completed', 'in_progress']);
    _resetPlanStateForTesting();
  });
});
