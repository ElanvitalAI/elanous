import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { registerAiConnectCommand } from '../cli/ai-connect-cli.js';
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
  expect(classifyKey('AQ.Ab8x', policy)?.id).toBe('agy'); // Gemini keys since 2026-05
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
  const cli = r.providers.find((p) => p.id === 'codex-cli')!;
  expect(cli.connected).toBe(false);
  expect(cli.tools!.map((t) => t.tool)).toEqual(['codex-cli', 'codex-desktop']);
  expect(r.providers.find((p) => p.id === 'claude')!.tools!.map((t) => t.tool)).toEqual(['claude-code']);
  expect(r.providers.find((p) => p.id === 'agy')!.tools!.map((t) => t.tool)).toEqual(['antigravity-cli']); // the app is not installed
  expect(r.providers.find((p) => p.id === 'grok')!.tools).toBeUndefined();
  const human = formatConnectReport(r);
  expect(human[0]).toBe('Connect your AI — 0 found on this Mac (values stay hidden)');
  expect(human.find((l) => l.includes('ChatGPT sign-in (Elanous)'))).toContain('eln ai login codex');
  expect(human.find((l) => l.includes('Codex CLI sign-in'))).toContain('Codex CLI · Codex desktop (ChatGPT app) here — sign in only:  eln ai login codex');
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

test('every program is asked at once, before the slower look at this computer — a silent one says so instead of «not found»', async () => {
  const asked: string[] = [];
  const release: (() => void)[] = [];
  const everyone = policy.providers.filter((p) => !p.keyOnly).map((p) => p.id);
  const answer = detectConnections({ ...macClean(), unanswered: new Set(['agy']),
    loginState: (p) => { asked.push(p.id); return new Promise((resolve) => { release.push(() => resolve(p.id === 'claude' ? 'signed-in' : 'unknown')); }); },
    vaultIds: async () => { expect(asked).toEqual(everyone); return []; } }, policy);
  await Promise.resolve();
  expect(asked).toEqual(everyone);
  for (const go of release) go();
  const r = await answer;
  expect(r.connected).toEqual(['claude']);
  expect(r.providers.find((p) => p.id === 'agy')!.notes![0]).toContain('did not answer in time');
});

// not-policy: a short limit keeps this isolated timeout case fast.
test('a silent Elanous account lookup starts alongside program probes and cannot hold the report', async () => {
  const asked: string[] = [];
  const r = await detectConnections({ ...macClean(),
    chatgptLoginState: () => { asked.push('chatgpt-elanous'); return new Promise(() => {}); },
    loginState: async (p) => { asked.push(p.id); return p.id === 'claude' ? 'signed-in' : 'out'; },
    vaultIds: async () => { expect(asked).toEqual([...policy.providers.filter((p) => !p.keyOnly).map((p) => p.id), 'chatgpt-elanous']); return []; },
  }, { ...policy, probeTimeoutMs: 10 });
  expect(r.connected).toEqual(['claude']);
  expect(r.providers.find((p) => p.id === 'chatgpt-elanous')!.notes![0]).toContain('did not answer in time');
});

// not-policy: a short limit keeps this isolated timeout case fast.
test('a silent program is bounded while the other program results survive', async () => {
  const asked: string[] = [];
  const r = await detectConnections({ ...macClean(),
    loginState: (p) => { asked.push(p.id); return p.id === 'agy' ? new Promise(() => {}) : Promise.resolve(p.id === 'claude' ? 'signed-in' : 'out'); },
  }, { ...policy, probeTimeoutMs: 10 });
  expect(asked).toEqual(policy.providers.filter((p) => !p.keyOnly).map((p) => p.id));
  expect(r.connected).toEqual(['claude']);
  expect(r.providers.find((p) => p.id === 'agy')!.notes![0]).toContain('did not answer in time');
});

test('Elanous ChatGPT remains connected when the separate Codex CLI is signed out', async () => {
  const r = await detectConnections({ ...macClean(), chatgptLoginState: async () => 'signed-in' }, policy);
  expect(r.connected).toEqual(['chatgpt-elanous']);
  expect(r.providers.find((p) => p.id === 'codex-cli')!.connected).toBe(false);
  expect(r.plan.ready).toBe(true);
});

test('eln ai login codex ends with 0 when either sign-in succeeded, and with 1 when none did, also beside an older CLI login', async () => {
  const ends = async (through: 'cli' | 'elanous' | 'nobody', before = false): Promise<number> => {
    let done = false; let code = 0;
    const program = new Command().exitOverride();
    registerAiConnectCommand(program, { out: () => {}, setExitCode: (c) => { code = c; }, signIn: async () => { done = true; return { ok: through !== 'nobody' }; },
      detect: () => ({ ...macClean(),
        loginState: async (p) => p.id !== 'codex' ? 'not-installed' : before || (done && through === 'cli') ? 'signed-in' : 'out',
        chatgptLoginState: async () => done && through === 'elanous' ? 'signed-in' : 'out' }) });
    await program.parseAsync(['ai', 'login', 'codex'], { from: 'user' });
    return code;
  };
  expect(await ends('cli')).toBe(0);
  expect(await ends('elanous')).toBe(0);
  expect(await ends('nobody')).toBe(1);
  expect(await ends('nobody', true)).toBe(1);
  expect(await ends('cli', true)).toBe(0);
});

test('the saved OpenAI key names stand on the «OpenAI API key» row and on neither sign-in row', async () => {
  const r = await detectConnections({ ...macClean(), vaultIds: async () => ['OPENAI_API_KEY', 'OPENAI_API_KEY_2'] }, policy);
  expect(r.providers.find((p) => p.id === 'codex')).toMatchObject({ label: 'OpenAI API key', vaultKeyNames: ['OPENAI_API_KEY', 'OPENAI_API_KEY_2'] });
  for (const id of ['chatgpt-elanous', 'codex-cli']) expect(r.providers.find((p) => p.id === id)!.vaultKeyNames ?? []).toEqual([]);
});
