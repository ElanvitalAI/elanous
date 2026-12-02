// HAND-GEMINI-RETIRE — the Gemini CLI hand is gone (personal service ended 2026-06-18).
// 내부 문서 `HAND-CONTRACT` §2 «✕ Gemini CLI — 붙이지 않는다» · §2a (agy is the automatic hand).
import { describe, expect, it } from 'bun:test';
import { ACP_BACKENDS, ACP_BACKEND_ALIASES, canonicalizeBackendId } from './backend-registry.js';
import { agentBackendNames, resolveBackend } from '../agent-mission/driver.js';

describe('HAND-GEMINI-RETIRE', () => {
  it('ACP_BACKENDS has no gemini entry and no alias points at it', () => {
    expect(Object.keys(ACP_BACKENDS)).not.toContain('gemini');
    expect(Object.values(ACP_BACKEND_ALIASES)).not.toContain('gemini');
    expect(canonicalizeBackendId('gm')).not.toBe('gemini');
  });

  it('the PTY mission backend is named agy, and gemini is refused (no alias)', () => {
    expect(agentBackendNames()).toContain('agy');
    expect(agentBackendNames()).not.toContain('gemini');
    expect(resolveBackend('agy').cmd).toBe('agy');
    expect(() => resolveBackend('gemini')).toThrow(/알 수 없는 agent backend 'gemini'/);
  });
});
