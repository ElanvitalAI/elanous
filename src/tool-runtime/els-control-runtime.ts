// ELN-TUI-ELSCONTROL-TOOL (DISPATCH-REGISTRY-ONE) — ToolRuntime wrapper for ElsControl so
// Next TUI dispatches ElsControl through the shared tool-runtime registry instead of a
// standalone direct closure. Leaves `surfaces` undefined so non-els surfaces (mcp/daemon
// without ELANOUS_ELS_SOCKET) never advertise it automatically.
import { buildElsControlTool, dispatchElsControl, ELS_CONTROL_TOOL_NAME } from '../els/els-control-tool.js';
import type { ToolRuntime, ToolRuntimeContext } from './types.js';

export const elsControlRuntime: ToolRuntime<Record<string, unknown>, { output: string }> = {
  id: ELS_CONTROL_TOOL_NAME,
  spec: buildElsControlTool(),
  async run(req: Record<string, unknown>, ctx: ToolRuntimeContext): Promise<{ output: string }> {
    const output = await dispatchElsControl(req, ctx?.confirmChannels ? { confirmChannels: ctx.confirmChannels } : undefined);
    return { output };
  },
};
