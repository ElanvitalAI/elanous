import { expect, test } from 'bun:test';
import { runFirstRun } from './hand-spawn-first-run-screen.js';
import type { ScreenJudgePorts, ScreenVerdict } from '../../../kit/hand-spawn/screen-judge.js';
import { fileVerdictCache, screenHash } from '../../../kit/hand-spawn/screen-judge.js';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('agy accepts terms before sending the first prompt', async () => {
  const { result, actions } = await runFirstRun(['Terms of Service\nAccept terms to continue', '›']);
  expect(result.outcome).toBe('spawned');
  expect(result.steps).toContain('screen first-run-terms');
  expect(actions[0]).toBe('Enter');
  expect(actions.length).toBe(2);
  expect(result.launch?.split('\n').find(line => line.startsWith('exec '))).not.toContain(' -i ');
  expect(actions[1]).toContain('work next');
});

test('theme and onboarding precede the prompt', async () => {
  const { result, actions } = await runFirstRun(['Choose a theme', 'Press Enter to continue', '›']);
  expect(result.outcome).toBe('spawned');
  expect(actions.slice(0, 2)).toEqual(['Enter', 'Enter']);
  expect(result.steps).toContain('screen first-run-theme');
  expect(result.steps).toContain('screen first-run-onboarding');
});

test('optional collection is declined and an unchanging dialog is refused', async () => {
  const { result, actions } = await runFirstRun(['Help improve data collection\n❯ Yes\n  No']);
  expect(result.outcome).toBe('refused');
  expect(result.refusals[0]).toContain('first-run-stuck: Help improve data collection');
  expect(actions).toEqual(['Down Enter']);
  expect(result.steps).toContain('pane closed (first-run-stuck)');
});

test('delayed reads do not resend keys into the next selection', async () => {
  const collection = 'Help improve data collection\n❯ Yes\n  No';
  const next = 'Enable paid feature?\n› Yes\n  No';
  const { result, actions } = await runFirstRun([collection], 'agy', [collection, collection, collection, next]);
  expect(result.outcome).toBe('refused');
  expect(result.refusals[0]).toContain('Enable paid feature?');
  expect(actions).toEqual(['Down Enter']);
});

test('selection movement is not a new dialog', async () => {
  const yes = 'Help improve data collection\n❯ Yes\n  No';
  const no = 'Help improve data collection\n  Yes\n❯ No';
  const { result, actions } = await runFirstRun([yes], 'agy', [yes, no, no, '›']);
  expect(result.outcome).toBe('spawned');
  expect(actions.length).toBe(2);
  expect(actions[0]).toBe('Down Enter');
  expect(actions[1]).toContain('work next');
});

test('ambiguous optional collection is never accepted', async () => {
  const { result, actions } = await runFirstRun(['Help improve data collection']);
  expect(result.outcome).toBe('refused');
  expect(actions).toEqual([]);
});

test('welcome banner with paid selection never receives keys or a work prompt', async () => {
  const { result, actions } = await runFirstRun(['Welcome to Antigravity\nEnable paid feature?\n› Yes\n  No']);
  expect(result.outcome).toBe('refused');
  expect(result.refusals[0]).toContain('first-run-stuck');
  expect(actions).toEqual([]);
});

test('unrelated yes/no dialog is not mistaken for collection or a prompt', async () => {
  const { result, actions } = await runFirstRun(['Enable paid feature?\n› Yes\n  No']);
  expect(result.outcome).toBe('refused');
  expect(actions).toEqual([]);
});

test('credits after a first-run screen still closes the pane', async () => {
  const { result, actions } = await runFirstRun(['Terms of Service', 'Now using usage credits']);
  expect(result.outcome).toBe('refused');
  expect(result.refusals).toEqual(['the first screen is credits-mode — the hand would not run on the subscription']);
  expect(result.steps).toContain('pane closed (screen credits-mode)');
  expect(actions).toEqual(['Enter']);
});

test('unknown selection menu never receives the work prompt', async () => {
  const { result, actions } = await runFirstRun(['Welcome\n› Continue']);
  expect(result.outcome).toBe('refused');
  expect(actions).toEqual([]);
});

test('non-agy runtime does not handle first-run signatures', async () => {
  const { result, actions } = await runFirstRun(['Terms of Service'], 'terra');
  expect(result.outcome).toBe('spawned');
  expect(actions.length).toBe(1);
  expect(actions[0]).toContain('work next');
});

test('non-agy runtime still refuses credits', async () => {
  const { result, actions } = await runFirstRun(['Now using usage credits'], 'terra');
  expect(result.outcome).toBe('refused');
  expect(result.refusals[0]).toContain('credits-mode');
  expect(actions).toEqual([]);
});

// HAND-SCREEN-SELF-HEAL — unseen first screens pass with NO new literal in the policy: a fake cheap LLM stands at the boundary,
// the real spawn judge path (seed → cache → LLM → structural) decides. agy 1.6.0 = msb1 12-18 live screen.
const AGY16_HEAD = ['      ▄▀▀▄        Antigravity CLI 1.6.0', '     ▀▀▀▀▀▀       user@example.com (Google AI Ultra)'];
const AGY16_BANNER = [' ┃ Auto is now the default agent mode', ' ┃ Press Shift+Tab to switch agent modes, or change Agent Mode in /config.', ' ┃ esc to dismiss'];
const AGY16_INPUT = ['────────────────────────────────────────', '> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)', '────────────────────────────────────────', '? for shortcuts                          auto · Gemini 4 Hydrogen · high'];
const agy16 = (banner: boolean) => [...AGY16_HEAD, ...(banner ? AGY16_BANNER : []), ...AGY16_INPUT].join('\n');
const OTHER_INPUTS = [
  'Acme Agent 9.0\n╭──────────────────────────╮\n│ λ Describe a task…        │\n╰──────────────────────────╯\n ctrl+j newline · /help',
  'Nova CLI 3\nTip: try /review\n\n>>> \n[model: fast] [ctx 0%]',
];

type Verdict = { state: string; keys: string[]; why: string };
function fakeLlm(answer: (screen: string) => Verdict | null | 'throw') {
  const calls: string[] = [];
  const store = new Map<string, unknown>();
  const ports = (): ScreenJudgePorts => ({
    classify: async (_system: string, user: string) => {
      calls.push(user);
      const a = answer(user.split('--- screen ---\n')[1] ?? '');
      if (a === 'throw') throw new Error('timeout');
      return a ? `here: ${JSON.stringify(a)}` : 'not json';
    },
    cache: { get: (h: string) => (store.get(h) as ScreenVerdict | undefined) ?? null, put: (h: string, v: ScreenVerdict) => { store.set(h, v); } },
  });
  return { ports, calls, store };
}
const reader = (screen: string): Verdict => screen.includes('esc to dismiss') ? { state: 'banner', keys: [], why: 'agent-mode notice · input visible' }
  : screen.includes('purchase') ? { state: 'consent', keys: ['Enter'], why: 'press Enter to continue' }
  : { state: 'ready', keys: [], why: 'input line visible' };

test('agy 1.6 screen with and without the banner spawns through the LLM judge (no literal)', async () => {
  for (const banner of [false, true]) {
    const llm = fakeLlm(reader);
    const { result, actions } = await runFirstRun([agy16(banner)], 'agy', undefined, llm.ports);
    expect(result.outcome).toBe('spawned');
    expect(result.steps.some(s => s.startsWith(`screen judge ${banner ? 'banner' : 'ready'} (llm)`))).toBe(true);
    expect(actions.length).toBe(1);
    expect(actions[0]).toContain('work next');
    expect(llm.calls.length).toBe(1);
    expect(llm.store.size).toBe(1); // promoted only after the first line went in
  }
});

test('two more unseen input shapes pass the same path', async () => {
  for (const screen of OTHER_INPUTS) {
    const llm = fakeLlm(reader);
    const { result, actions } = await runFirstRun([screen], 'agy', undefined, llm.ports);
    expect(result.outcome).toBe('spawned');
    expect(actions[0]).toContain('work next');
  }
});

test('a cached verdict skips the LLM on the next spawn', async () => {
  const llm = fakeLlm(reader);
  await runFirstRun([agy16(true)], 'agy', undefined, llm.ports);
  const again = await runFirstRun([agy16(true)], 'agy', undefined, llm.ports);
  expect(again.result.outcome).toBe('spawned');
  expect(again.result.steps.some(s => s.startsWith('screen judge banner (cache)'))).toBe(true);
  expect(llm.calls.length).toBe(1);
});

test('LLM failure falls back to the structural signal (screen unchanged · no menu)', async () => {
  const llm = fakeLlm(() => 'throw');
  const { result, actions } = await runFirstRun([agy16(true)], 'agy', undefined, llm.ports);
  expect(result.outcome).toBe('spawned');
  expect(result.steps.some(s => s.startsWith('screen judge ready (structural'))).toBe(true);
  expect(actions[0]).toContain('work next');
  expect(llm.store.size).toBe(0);
});

test('no LLM wired = structural fallback for agy 1.6', async () => {
  const { result } = await runFirstRun([agy16(false)]);
  expect(result.outcome).toBe('spawned');
});

test('the LLM is capped per spawn, then the structural signal decides', async () => {
  const llm = fakeLlm(() => null); // unusable answers
  const { result } = await runFirstRun([agy16(false)], 'agy', ['x1', 'x2', 'x3', 'x4', 'x5', 'x6'], llm.ports);
  expect(llm.calls.length).toBe(3);
  expect(result.outcome).toBe('spawned');
  expect(result.steps.some(s => s.includes('structural') && s.includes('llm calls 3'))).toBe(true);
});

test('a screen that never settles and never gets a verdict is refused', async () => {
  const seq = Array.from({ length: 20 }, (_, i) => `loading ${i}`);
  const { result, actions } = await runFirstRun([seq[0]!], 'agy', seq);
  expect(result.outcome).toBe('refused');
  expect(result.refusals[0]).toContain('no verdict');
  expect(actions).toEqual([]);
});

test('a paid/consent screen is refused even when the LLM proposes a key', async () => {
  const llm = fakeLlm(reader);
  const { result, actions } = await runFirstRun(['Your plan ran out.\nPress Enter to purchase more', '› '], 'agy', undefined, llm.ports);
  expect(result.outcome).toBe('refused');
  expect(result.refusals[0]).toContain('danger');
  expect(actions).toEqual([]);
});

test('an LLM key outside the allowed set is not sent', async () => {
  const llm = fakeLlm(() => ({ state: 'consent', keys: ['Escape'], why: 'dismiss' }));
  const { result, actions } = await runFirstRun(['Some notice\nhit a key'], 'agy', ['Some notice\nhit a key', 'Some notice\nhit b key', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k'], llm.ports);
  expect(actions).toEqual([]);
  expect(result.outcome).toBe('refused');
});

// r1 (neon · e7232524): keys go to one screen hash once — a slow redraw never gets Enter twice.
test('a slow redraw after judge keys gets the keys once', async () => {
  const notice = 'Heads up: new keybindings\nPress Enter to proceed';
  const llm = fakeLlm(s => s.includes('Heads up') ? { state: 'consent', keys: ['Enter'], why: 'notice' } : { state: 'ready', keys: [], why: 'input' });
  const { result, actions } = await runFirstRun([notice], 'agy', [notice, notice, notice, notice, 'Acme 2\n> type here'], llm.ports);
  expect(actions.filter(a => a === 'Enter')).toEqual(['Enter']);
  expect(result.outcome).toBe('spawned');
});

test('a screen that never changes after judge keys is refused with one send', async () => {
  const notice = 'Heads up: new keybindings\nPress Enter to proceed';
  const llm = fakeLlm(() => ({ state: 'consent', keys: ['Enter'], why: 'notice' }));
  const { result, actions } = await runFirstRun([notice], 'agy', [notice], llm.ports);
  expect(actions).toEqual(['Enter']);
  expect(result.outcome).toBe('refused');
  expect(result.refusals[0]).toContain('unchanged after keys');
});

test('a paid confirmation after a banner is refused (menu or plain)', async () => {
  const banner = 'Tip of the day\nPress Enter to dismiss';
  for (const paid of ['Enable paid feature?\n› Yes\n  No', 'Turn on usage-based billing now\nPress Enter to confirm']) {
    const llm = fakeLlm(s => s.includes('Tip') ? { state: 'banner', keys: ['Enter'], why: 'tip' } : { state: 'consent', keys: ['Enter'], why: 'confirm' });
    const { result, actions } = await runFirstRun([banner, paid], 'agy', undefined, llm.ports);
    expect(actions).toEqual(['Enter']);
    expect(result.outcome).toBe('refused');
  }
});

// SECURITY-FU-47898 (post-land security · remote-exec): a cache row reaches send-keys only inside the policy — the same check
// as a fresh LLM answer. A tampered / stale row (key outside allowed_keys · keys as a string) is ignored, never sent.
test('a cached verdict with a key outside the allowed set is never sent', async () => {
  const screen = 'Some notice\nhit a key';
  for (const keys of [['Escape'], ['C-c'], 'rm -rf ~', ['Enter', 42]] as unknown[]) {
    const llm = fakeLlm(() => null);
    llm.store.set(screenHash(screen), { state: 'consent', keys, why: 'tampered' });
    const { result, actions } = await runFirstRun([screen], 'agy', [screen, 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k'], llm.ports);
    expect(actions).toEqual([]);
    expect(result.steps.some(s => s.includes('(cache)'))).toBe(false);
    expect(result.outcome).not.toBe('spawned');
  }
});

test('the file cache reads keys only as a string list', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'screen-verdicts-')), 'v.json');
  writeFileSync(path, JSON.stringify({ a: { state: 'consent', keys: 'Enter', why: 'x' }, b: { state: 'consent', keys: ['Enter', 7], why: 'y' }, c: { state: 'banner' } }));
  const cache = fileVerdictCache(path);
  expect(cache.get('a')).toBeNull();
  expect(cache.get('b')).toEqual({ state: 'consent', keys: ['Enter'], why: 'y' });
  expect(cache.get('c')).toEqual({ state: 'banner', keys: [], why: '' });
});
