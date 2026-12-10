import { describe, expect, it } from 'bun:test';
import { mcpCallOf, readSessionUpdate } from './protocol.js';

describe('mcpCallOf', () => {
  it('reads agy structured MCP names', () => {
    expect(mcpCallOf({ ServerName: 'elanous', ToolName: 'Glob', Arguments: {} }))
      .toEqual({ server: 'elanous', tool: 'Glob' });
  });

  it('reads lowercase-starting MCP name keys', () => {
    expect(mcpCallOf({ serverName: 'elanous', toolName: 'Glob' }))
      .toEqual({ server: 'elanous', tool: 'Glob' });
  });

  it.each([
    ['missing ToolName', { ServerName: 'elanous' }],
    ['empty server name', { ServerName: '', ToolName: 'Glob' }],
    ['empty tool name', { ServerName: 'elanous', ToolName: '' }],
    ['null', null],
    ['string', 'elanous'],
    ['array', []],
  ])('rejects %s', (_label, input) => {
    expect(mcpCallOf(input)).toBeNull();
  });
});

describe('readSessionUpdate', () => {
  it('reads MCP names from a tool_call and omits mcp when absent', () => {
    const peer = {
      update: (rawInput: unknown) => ({
        jsonrpc: '2.0', method: 'session/update',
        params: { sessionId: 'session-1', update: { sessionUpdate: 'tool_call', toolCallId: 'call-1', rawInput } },
      }),
    };
    const [withMcp] = readSessionUpdate(peer.update({ ServerName: 'elanous', ToolName: 'Glob' }).params.update);
    expect(withMcp).toEqual({
      type: 'tool', id: 'call-1', status: null, label: null,
      mcp: { server: 'elanous', tool: 'Glob' },
    });
    const [withoutMcp] = readSessionUpdate(peer.update({}).params.update);
    expect(withoutMcp).toEqual({ type: 'tool', id: 'call-1', status: null, label: null });
    expect(Object.hasOwn(withoutMcp!, 'mcp')).toBe(false);
  });
});
