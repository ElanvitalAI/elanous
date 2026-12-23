import { expect, test } from 'bun:test';
import { applyCodexCliHome, chooseCodexCliHome, codexCliHomePatch, codexHomeCandidates, type CodexHomeCandidate, type LiveCodexHomePorts } from './codex-cli-home.js';

const C = (account: string, home: string | null, pace: number | null): CodexHomeCandidate => ({ account, home, pace });
const both = [C('team', '/h/.codex-new', 0.9), C('third', null, 0.1), C('default', '/h/.codex', 1.5)];

test('pin with a login home on this host → that home', () => {
  const c = chooseCodexCliHome({ pinned: 'team', pinnedHome: null, callerCodexHome: '/h/.codex', candidates: both });
  expect(c).toMatchObject({ account: 'team', home: '/h/.codex-new', source: 'pinned' });
  expect(codexCliHomePatch(c)).toEqual({ CODEX_HOME: '/h/.codex-new', ELANOUS_CODEX_ACCOUNT: 'team' });
});

test('pin ⊕ ELANOUS_CODEX_ACCOUNT_HOME → the named home', () => {
  expect(chooseCodexCliHome({ pinned: 'third', pinnedHome: '/x/third', callerCodexHome: null, candidates: both })).toMatchObject({ account: 'third', home: '/x/third', source: 'pinned-home' });
});

test('pinned account without a login here → lowest pace logged-in account, with the reason', () => {
  const c = chooseCodexCliHome({ pinned: 'third', pinnedHome: null, callerCodexHome: null, candidates: both });
  expect(c).toMatchObject({ account: 'team', home: '/h/.codex-new', source: 'pace' });
  expect(c.why).toContain('third has no login on this host');
});

test('no pin ⊕ caller CODEX_HOME → kept', () => {
  const c = chooseCodexCliHome({ pinned: null, pinnedHome: null, callerCodexHome: '/caller', candidates: both });
  expect(c).toMatchObject({ home: null, source: 'caller-codex-home' });
  expect(codexCliHomePatch(c)).toEqual({});
});

test('no pin → lowest pace · unknown pace counts as 0 · ties keep pack order', () => {
  expect(chooseCodexCliHome({ pinned: null, pinnedHome: null, callerCodexHome: null, candidates: [C('team', '/t', 1.2), C('default', '/d', 0.3)] }).account).toBe('default');
  expect(chooseCodexCliHome({ pinned: null, pinnedHome: null, callerCodexHome: null, candidates: [C('team', '/t', null), C('default', '/d', 0.3)] }).account).toBe('team');
  expect(chooseCodexCliHome({ pinned: null, pinnedHome: null, callerCodexHome: null, candidates: [C('team', '/t', null), C('default', '/d', null)] }).account).toBe('team');
});

test('no login home anywhere → unchanged with the reason · an invalid pin is no pin', () => {
  expect(chooseCodexCliHome({ pinned: 'team', pinnedHome: null, callerCodexHome: null, candidates: [C('team', null, 0)] })).toMatchObject({ home: null, source: 'none' });
  expect(chooseCodexCliHome({ pinned: '../evil', pinnedHome: '/evil', callerCodexHome: '/caller', candidates: both }).source).toBe('caller-codex-home');
});

const ports = (over: Partial<LiveCodexHomePorts> = {}): LiveCodexHomePorts => ({
  accounts: () => [{ account: 'team', homes: ['~/.codex-new'] }, { account: 'third', homes: ['~/.codex-third'] }, { account: 'default', homes: [] }],
  pace: () => ({ 'openai-codex:team': { pace: 0.5 }, 'openai-codex:default': { pace: 1.4 } }),
  hasLogin: (h) => h === '/u/.codex-new' || h === '/u/.codex',
  home: () => '/u',
  ...over,
});

test('candidates: declared homes expand ~ on this host · default falls back to the CLI ~/.codex · pace by provider:account', () => {
  expect(codexHomeCandidates(ports())).toEqual([C('team', '/u/.codex-new', 0.5), C('third', null, null), C('default', '/u/.codex', 1.4)]);
  expect(codexHomeCandidates(ports({ pace: () => { throw new Error('hq down'); } })).map(c => c.pace)).toEqual([null, null, null]);
});

test('applyCodexCliHome patches the env in place and never throws', () => {
  const env: Record<string, string | undefined> = { PATH: '/bin' };
  expect(applyCodexCliHome(env, { ELANOUS_CODEX_ACCOUNT: 'team' }, ports()).source).toBe('pinned');
  expect(env).toEqual({ PATH: '/bin', CODEX_HOME: '/u/.codex-new', ELANOUS_CODEX_ACCOUNT: 'team' });
  const broken: Record<string, string | undefined> = { CODEX_HOME: '/keep' };
  const c = applyCodexCliHome(broken, {}, ports({ accounts: () => { throw new Error('pack unreadable'); } }));
  expect(c.source).toBe('none');
  expect(broken).toEqual({ CODEX_HOME: '/keep' });
});

// Without a readable pack the CLI would run on the login in ~/.codex, and nobody could say who pays.
test('no readable account pack → refused · a run pointed at a pack file that does not exist keeps the legacy pick', () => {
  const ports = { decision: () => ({ revision: null, accounts: [], route: {} }), accounts: () => [], pace: () => ({}), hasLogin: () => false, home: () => '/h' } as unknown as LiveCodexHomePorts;
  const before = process.env.LLM_ACCOUNT_POLICY_PACK;
  try {
    delete process.env.LLM_ACCOUNT_POLICY_PACK;
    expect(() => applyCodexCliHome({}, {}, ports)).toThrow('account policy unavailable');
    process.env.LLM_ACCOUNT_POLICY_PACK = import.meta.path;
    expect(() => applyCodexCliHome({}, {}, ports)).toThrow('account policy unavailable');
    process.env.LLM_ACCOUNT_POLICY_PACK = '/no/such/pack.yaml';
    expect(applyCodexCliHome({}, {}, ports).source).toBe('none');
  } finally {
    if (before === undefined) delete process.env.LLM_ACCOUNT_POLICY_PACK; else process.env.LLM_ACCOUNT_POLICY_PACK = before;
  }
});
