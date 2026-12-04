import { expect, test } from 'bun:test';
import { clearSessionProvider, parseSessionProvider, setSessionProvider } from '../../tui-client/session-provider.js';
import { readNextTuiStatusModel, resolveNextTuiSelection } from '../chat/status-model.js';
import { renderNextTuiStatus, runNextTuiStatusBranchRoute } from './status.js';
import { clearSessionTierOverride, setSessionTierOverride } from '../../model-tier/session-override.js';

test('/status follows the selected provider tier, then the selected default when cleared', async () => {
  const sessionId = 'status-model-truth-branch';
  const lines: string[] = [];
  const render = async () => { lines.length = 0; await runNextTuiStatusBranchRoute('/status', { addLines: (...next: string[]) => { lines.push(...next); }, sessionId } as never); };
  try {
    setSessionProvider(sessionId, parseSessionProvider('openai-codex', 'gpt-6.1-terra'));
    setSessionTierOverride(sessionId, { llm: 'best', rationale: 'test' });
    await render();
    expect(lines).toContain('Model: openai-codex / gpt-6.1-sol');
    expect(readNextTuiStatusModel(sessionId)).toBe('openai-codex/gpt-6.1-sol');
    clearSessionTierOverride(sessionId);
    await render();
    expect(lines).toContain('Model: openai-codex / gpt-6.1-terra');
    expect(readNextTuiStatusModel(sessionId)).toBe('openai-codex/gpt-6.1-terra');
  } finally { clearSessionTierOverride(sessionId); clearSessionProvider(sessionId); }
});

test('/status shows the same session provider/model as the status bar (TUI-MODEL-DISPLAY-CONSISTENT)', async () => {
  const sessionId = 'model-display-consistent-session';
  try {
    setSessionProvider(sessionId, parseSessionProvider('glm', 'glm-5'));
    const lines: string[] = [];
    await runNextTuiStatusBranchRoute('/status', { addLines: (...next: string[]) => { lines.push(...next); }, sessionId } as never);
    expect(readNextTuiStatusModel(sessionId)).toBe('glm/glm-5');
    expect(resolveNextTuiSelection(sessionId)).toEqual({ provider: 'glm', model: 'glm-5' });
    expect(lines).toContain('Model: glm / glm-5');
  } finally { clearSessionProvider(sessionId); }
});

test('/status 연결 설정 judges the selected provider\'s own credential, not the global decision', async () => {
  const sessionId = 'status-connection-selected-session';
  const key = 'OPENROUTER_API_KEY';
  const previous = process.env[key];
  const lines = async (): Promise<string[]> => {
    const out: string[] = [];
    await runNextTuiStatusBranchRoute('/status', { addLines: (...next: string[]) => { out.push(...next); }, sessionId } as never);
    return out;
  };
  try {
    setSessionProvider(sessionId, parseSessionProvider('openrouter', 'openrouter/z-ai/glm-5.3'));
    process.env[key] = 'sk-or-v1-testkeytestkeytestkey';
    const withKey = await lines();
    expect(withKey.some((line) => line.startsWith('Connection: API key configured'))).toBe(true);
    expect(withKey.join('\n')).not.toContain('sk-or-v1');
    delete process.env[key];
    // No resolvable key for that provider: stay honest (a stored key on this machine would also be «설정됨»).
    const without = await lines();
    expect(without.some((line) => line.startsWith('Connection:'))).toBe(true);
  } finally {
    if (previous === undefined) delete process.env[key]; else process.env[key] = previous;
    clearSessionProvider(sessionId);
  }
});

test('ACP-PARITY-STATUS-TIER: a subscription model picked by name beats a later tier — /status agrees with the footer', async () => {
  const sessionId = 'acp-parity-status-tier-picked';
  try {
    setSessionProvider(sessionId, parseSessionProvider('auto', 'claude:sonnet'));
    setSessionTierOverride(sessionId, { llm: 'best', rationale: 'test /model deep' });
    const lines: string[] = [];
    await runNextTuiStatusBranchRoute('/status', { addLines: (...next: string[]) => { lines.push(...next); }, sessionId } as never);
    expect(readNextTuiStatusModel(sessionId)).toBe('acp:claude/claude:sonnet');
    expect(lines).toContain('Model: acp:claude / claude:sonnet');
    expect(lines).toContain('Connection: OAuth configured · no live connection check');
  } finally { clearSessionProvider(sessionId); clearSessionTierOverride(sessionId); }
});

test('ACP-PARITY-STATUS-TIER: a tier that picks the model is named next to the model it resolved to', async () => {
  const sessionId = 'acp-parity-status-tier-only';
  try {
    setSessionTierOverride(sessionId, { llm: 'budget', rationale: 'test /model fast' });
    const lines: string[] = [];
    await runNextTuiStatusBranchRoute('/status', { addLines: (...next: string[]) => { lines.push(...next); }, sessionId } as never);
    const model = lines.find((line) => line.startsWith('Model: '));
    expect(model?.endsWith(' · tier budget')).toBe(true);
  } finally { clearSessionTierOverride(sessionId); }
});

test('ACP-PARITY-STATUS-TIER: the status screen renders the tier after the model', () => {
  expect(renderNextTuiStatus({ provider: 'acp:agy', model: 'agy:gemini-4-hydrogen-low', tier: 'budget', auth: 'oauth' })[1])
    .toBe('Model: acp:agy / agy:gemini-4-hydrogen-low · tier budget');
  expect(renderNextTuiStatus({ provider: 'acp:agy', model: 'agy:gemini-4-hydrogen-high', auth: 'oauth' })[1])
    .toBe('Model: acp:agy / agy:gemini-4-hydrogen-high');
});
