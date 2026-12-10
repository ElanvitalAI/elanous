import { expect, test } from 'bun:test';
import { classifyKey, detectConnections, formatConnectReport, loadAiConnectPolicy, planConnect, type AiConnectDeps } from './ai-connect.js';

const policy = loadAiConnectPolicy();

test('the policy rows load in order and every row can take a key', () => {
  expect(policy.providers.map((p) => p.id)).toEqual(['codex', 'claude', 'agy', 'grok', 'glm', 'openrouter']);
  for (const p of policy.providers) expect(p.keyEnv).toMatch(/^[A-Z][A-Z0-9_]+$/);
  expect(policy.noLlm.options[0]!.id).toBe('free-gemini');
  expect(policy.specialCode.gives.relay).toEqual(['codex', 'claude']);
});

test('a pasted key is told by its longest prefix', () => {
  expect(classifyKey('sk-ant-api03-x', policy)?.id).toBe('claude');
  expect(classifyKey('sk-or-v1-x', policy)?.id).toBe('openrouter');
  expect(classifyKey('sk-proj-x', policy)?.id).toBe('codex');
  expect(classifyKey('AIzaSyX', policy)?.id).toBe('agy');
  expect(classifyKey('xai-x', policy)?.id).toBe('grok');
  expect(classifyKey('f00d.feed', policy)).toBeNull();
});

test('the footer: any number found → ready · none → no-AI choices, never a question', () => {
  const row = (id: string, connected: boolean) => ({ id, label: id, connected, sources: [], actions: ['key' as const], keyUrl: '' });
  expect(planConnect([row('codex', true)], policy, 8)).toMatchObject({ found: 1, ready: true, questions: 0, continueTo: 'ready' });
  const none = planConnect([row('codex', false)], policy, 8);
  expect(none).toMatchObject({ found: 0, ready: false, questions: 0, continueTo: 'no-ai' });
  expect(none.options!.some((o) => o.id === 'local')).toBe(false);
  expect(planConnect([row('codex', false)], policy, 32).options!.some((o) => o.id === 'local')).toBe(true);
});

// AI-CONNECT-TOOLS-HERE (OP 12-10 21:3x · 대표 «네 진행») — minih clean standard user (evidence seat-state/OP/evidence/20261210/mac-onboard/):
//   doctor --onboarding knew Codex CLI · Claude Code · agy were installed (not signed in); `eln ai` said «0 found on this PC», sources
//   empty — the screen had nothing to draw «Codex is here — sign in only» from · the code row said `eln ai code`, the no-AI choice
//   `eln grant redeem` · «this PC» on a Mac.
const macClean = (platform: NodeJS.Platform = 'darwin'): AiConnectDeps => ({
  platform, env: {}, home: '/Users/elnmac1210', exists: () => false,
  loginState: async (p) => (p.id === 'codex' ? 'out' : p.id === 'claude' || p.id === 'agy' ? 'out' : 'not-installed'),
  vaultIds: async () => [], shellEnvNames: async () => [], totalMemoryGb: () => 16,
  toolsHere: async () => [
    { tool: 'codex-cli', label: 'Codex CLI', installed: true, signedIn: false },
    { tool: 'codex-desktop', label: 'Codex desktop (ChatGPT app)', installed: true, signedIn: null },
    { tool: 'claude-code', label: 'Claude Code', installed: true, signedIn: false },
    { tool: 'antigravity-cli', label: 'Antigravity CLI (agy)', installed: true, signedIn: null },
    { tool: 'antigravity-app', label: 'Antigravity app', installed: false, signedIn: null },
    { tool: 'elanous-cli', label: 'Elanous CLI (eln)', installed: true, signedIn: null },
  ],
});

test('mac clean user: tools the doctor found are on their rows («here — sign in only») · never a ✓ by themselves', async () => {
  const r = await detectConnections(macClean(), policy);
  expect(r.connected).toEqual([]);
  expect(r.device).toBe('Mac');
  const codex = r.providers.find((p) => p.id === 'codex')!;
  expect(codex.connected).toBe(false);
  expect(codex.tools!.map((t) => t.tool)).toEqual(['codex-cli', 'codex-desktop']);
  expect(r.providers.find((p) => p.id === 'claude')!.tools!.map((t) => t.tool)).toEqual(['claude-code']);
  expect(r.providers.find((p) => p.id === 'agy')!.tools!.map((t) => t.tool)).toEqual(['antigravity-cli']); // the app is not installed
  expect(r.providers.find((p) => p.id === 'grok')!.tools).toBeUndefined();
  const human = formatConnectReport(r);
  expect(human[0]).toBe('Connect your AI — 0 found on this Mac (values stay hidden)');
  expect(human.find((l) => l.includes('ChatGPT · Codex'))).toContain('Codex CLI · Codex desktop (ChatGPT app) here — sign in only:  eln ai login codex');
  expect(human.some((l) => /✗|not connected|missing/i.test(l))).toBe(false); // a choice, not a problem
});

test('one spelling for the special code on the whole screen · «this PC» off macOS', async () => {
  const human = formatConnectReport(await detectConnections(macClean(), policy));
  expect(human.some((l) => l.includes('eln ai code <CODE>'))).toBe(true);
  expect(human.some((l) => l.includes('grant redeem'))).toBe(false);
  expect(policy.noLlm.options.find((o) => o.id === 'code')!.how).toBe('eln ai code <CODE>');
  const win = await detectConnections(macClean('win32'), policy);
  expect(win.device).toBe('PC');
  expect(formatConnectReport(win)[0]).toContain('found on this PC');
});

test('no doctor rows (old desktop · probe failed) → the list as before', async () => {
  const r = await detectConnections({ ...macClean(), toolsHere: async () => { throw new Error('probe failed'); } }, policy);
  for (const p of r.providers) expect(p.tools).toBeUndefined();
});
