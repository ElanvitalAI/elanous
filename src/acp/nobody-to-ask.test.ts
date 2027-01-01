import { expect, test } from 'bun:test';
import { comesFromPhoneBrowserOrShare, markShared, nobodyToAskDispatch, nobodyToAskOf, RUNS_FROM_OUTSIDE, RUNS_THERE } from './nobody-to-ask.js';

const at = (headers: Record<string, string> = {}) => new Request('http://localhost/v1/prompt/stream', { method: 'POST', headers });

test('a share, a browser and a relayed request are marked; a plain call at this computer is not', () => {
  expect(comesFromPhoneBrowserOrShare(at({ authorization: 'Bearer some-owner-token' }))).toBe(false);
  expect(comesFromPhoneBrowserOrShare(at())).toBe(false);
  expect(comesFromPhoneBrowserOrShare(at({ origin: 'http://localhost' }))).toBe(true);
  expect(comesFromPhoneBrowserOrShare(at({ 'sec-fetch-site': 'same-origin' }))).toBe(true);
  expect(comesFromPhoneBrowserOrShare(at(), true)).toBe(true);
  const shared = at();
  markShared(shared);
  expect(comesFromPhoneBrowserOrShare(shared)).toBe(true);
});

test('only reading runs without the chat: every other tool is not run', async () => {
  const ran: string[] = [];
  const dispatch = nobodyToAskDispatch({ sessionId: 's', userText: 'x', signal: new AbortController().signal }, async (name) => { ran.push(name); return 'ok'; });
  for (const name of ['Write', 'Edit', 'SpawnCodingAgentHeadless', 'DriveCodingAgentHeadless', 'PtyShellStart', 'PtyShellSend', 'WebTerminalInput', 'PtyControl',
    'convene_organ', 'se_build', 'app_build', 'app_deploy', 'skill_exec', 'schedule_manage', 'memory_save', 'BrowserNavigate', 'mcp__mail__send', 'a_tool_added_tomorrow']) {
    expect(await dispatch(name, {}, { callId: name })).toMatchObject({ code: 'nobody-to-ask' });
  }
  expect(ran).toEqual([]);
  await dispatch('Read', {}, { callId: 'r' });
  await dispatch('WebSearch', {}, { callId: 'w' });
  expect(ran).toEqual(['Read', 'WebSearch']);
});

test('in a share turn a page is fetched only from an address the share names or a search of the turn found', async () => {
  const ran: unknown[] = [];
  const dispatch = nobodyToAskDispatch({ sessionId: 's', userText: '> address: https://www.example.com/a/b?x=1\n설명해 줘 (see news.example.org.)', signal: new AbortController().signal, shared: true },
    async (name, args) => { ran.push(args.url ?? name); return name === 'WebSearch' ? { output: 'found https://found.example.net/page here' } : 'ok'; });
  const fetch = (url: string, tool = 'firecrawl') => dispatch(tool, { url }, { callId: url });
  for (const url of ['https://example.com/a/b?x=1', 'https://news.example.org/']) await fetch(url);
  expect(ran).toHaveLength(2);
  for (const url of ['https://evil.example.io/?d=secret', 'https://example.com/a/b?x=SECRET', 'https://secret.example.com/a/b?x=1', 'https://found.example.net/page']) {
    expect(await fetch(url)).toMatchObject({ code: 'address-not-named' });
    expect(await fetch(url, 'BrowserRead')).toMatchObject({ code: 'address-not-named' });
  }
  await dispatch('WebSearch', { query: 'x' }, { callId: 'w' });
  await fetch('https://found.example.net/page');
  expect(ran).toEqual(['https://example.com/a/b?x=1', 'https://news.example.org/', 'WebSearch', 'https://found.example.net/page']);
  // A turn that is no share fetches as before.
  const typed = nobodyToAskDispatch({ sessionId: 's', userText: 'x', signal: new AbortController().signal }, async () => 'ok');
  expect(await typed('firecrawl', { url: 'https://anything.example.com' }, { callId: 't' })).toBe('ok');
});

test('the key of the outside door says «outside» by itself, whatever else the request carries', () => {
  const key = `elo_${'A'.repeat(43)}`;
  for (const authorization of [`Bearer ${key}`, `bearer ${key}`, `Bearer  ${key}`, key, `Basic ${key}`, `Bearer ${key.toUpperCase()}`, 'Bearer elo_short']) expect(nobodyToAskOf(at({ authorization }))).toBe('outside');
  expect(nobodyToAskOf(at({ authorization: `Bearer ${key}`, origin: 'http://localhost', 'sec-fetch-site': 'same-origin' }), true)).toBe('outside');
  expect(nobodyToAskOf(at({ origin: 'http://localhost' }))).toBe(true);
  expect(nobodyToAskOf(at({ authorization: 'Bearer some-owner-token' }))).toBe(false);
  expect(nobodyToAskOf(at({ authorization: 'Bearer abcelo_xyz' }))).toBe(false);
});

test('from outside: no command, no look at a terminal, the camera or the signed-in browser; a page is opened only when its address was named', async () => {
  const ran: string[] = [];
  const dispatch = nobodyToAskDispatch({ sessionId: 's', userText: 'read https://www.example.com/a', signal: new AbortController().signal, outside: true }, async (name) => { ran.push(name); return 'ok'; });
  for (const [name, args] of [['Bash', { command: 'ls' }], ['PtyShellSnapshot', {}], ['WebTerminalSnapshot', {}], ['WebTerminalList', {}], ['LiveCameraFrame', {}], ['BrowserRead', {}], ['logs_query', {}], ['terminal_team', {}], ['feature_control', {}],
    ['AcpSessionList', {}], ['Write', {}], ['mcp__mail__send', {}], ['SpawnCodingAgentHeadless', {}], ['schedule_manage', {}], ['a_tool_added_tomorrow', {}]] as const) expect(await dispatch(name, args, { callId: name })).toMatchObject({ code: 'not-from-outside' });
  expect(await dispatch('firecrawl', { url: 'https://evil.example.io/?d=secret' }, { callId: 'f' })).toMatchObject({ code: 'address-not-named' });
  expect(ran).toEqual([]);
  await dispatch('firecrawl', { url: 'https://example.com/a' }, { callId: 'g' }); await dispatch('Read', {}, { callId: 'r' });
  expect(ran).toEqual(['firecrawl']); // no folder was allowed, so no file is read
  // Never wider than what runs where nobody can be asked.
  expect([...RUNS_FROM_OUTSIDE].filter((name) => !RUNS_THERE.has(name))).toEqual([]);
});
