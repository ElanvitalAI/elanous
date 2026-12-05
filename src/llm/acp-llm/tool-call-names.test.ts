// ACP-TOOL-CALL-NAMES — a claude session (MCP tools as mcp__elanous__<Name>) is told the prefixed names, so a bare
// `RunShell` from the caller's instructions is not a «No such tool available» round (eln OP 12-05: 18 in 3 h).
import { describe, expect, it } from 'bun:test';
import { ACP_LLM_BACKENDS, buildSessionMeta, toolCallNameNote } from './backends.js';

const promptOf = (meta: Record<string, unknown>): string => String(meta.systemPrompt);

describe('ACP-TOOL-CALL-NAMES', () => {
  it('claude + MCP tools: the system prompt keeps the caller text and ends with the name map', () => {
    const prompt = promptOf(buildSessionMeta(ACP_LLM_BACKENDS.claude, 'You are OP. Use RunShell and MsgPost.', 'elanous'));
    expect(prompt.startsWith('You are OP. Use RunShell and MsgPost.')).toBe(true);
    expect(prompt).toContain('RunShell → mcp__elanous__RunShell');
  });

  it('claude + MCP tools with an empty system prompt: the name map is still there', () => {
    expect(promptOf(buildSessionMeta(ACP_LLM_BACKENDS.claude, '', 'elanous'))).toContain('RunShell → mcp__elanous__RunShell');
  });

  it('no tools → the caller text alone', () => {
    expect(promptOf(buildSessionMeta(ACP_LLM_BACKENDS.claude, 'You are OP.'))).toBe('You are OP.');
  });

  it('a backend whose tool label is not the claude tool name → no note', () => {
    expect(toolCallNameNote(ACP_LLM_BACKENDS.agy, 'elanous')).toBeNull();
  });
});
