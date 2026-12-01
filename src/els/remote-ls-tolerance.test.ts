// ELS-REMOTE-LS-TOLERANCE (대표 12-01 19:2x «원격 목록은 조회 타이밍을 늘려주거나 맥스 대기 시간도 늘려주세요»).
// Synthetic remote hosts only (fake list · a loopback server); expected values are literals, independent of the product.
import { expect, test } from 'bun:test';
import type { Attached } from './attach-client.js';
import { createAttachApp } from './attach-app.js';
import type { ElsResult } from './core.js';
import { fetchHostJson } from './hosts.js';
import { loadRemoteLsPolicy, parseRemoteLsPolicy } from './remote-ls-policy.js';
import { isActiveSeat, layoutSpaceList, type SpaceTabRow } from './space-tabs-view.js';

const plain = (text: string): string => text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');
const local = JSON.stringify({ workspaces: [], tabs: [], panes: [{ address: 'w1/t1/p1', workspace: 'name-w1', pane: 'p1', title: 'mine', state: 'idle' }] });
const fedRow = (host: string, ws: string, pane: string, title: string, state: string) =>
  ({ ws, tab: 't1', pane, title, cwd: '/x', state, host, reach: 'up', address: `${host}:${ws}/t1/${pane}` });
const fedAnswer = (farh: 'up' | 'down'): ElsResult => ({ exitCode: 0, message: JSON.stringify({
  hosts: [{ name: 'farh', reach: farh }, { name: 'nearh', reach: 'up' }], workspaces: [], tabs: [],
  panes: [...(farh === 'up' ? [fedRow('farh', 'wa', 'pa', 'review', 'working')] : []), fedRow('nearh', 'wb', 'pb', 'gate', 'working')] }) });

function app(list: () => Promise<ElsResult>) {
  const screens: string[] = [];
  let tick: () => void = () => {};
  const made = createAttachApp({
    request: async (request): Promise<ElsResult> => request.op === 'ls' ? { exitCode: 0, message: local } : { exitCode: 0, message: '' },
    attach: (): Attached => ({ input: () => {}, resize: () => {}, scroll: () => {}, detach: () => {} }),
    write: (text) => { screens.push(plain(text)); }, size: () => ({ cols: 120, rows: 16 }), cwd: '/w', env: {},
    setInterval: (callback) => { tick = callback; return 0; }, clearInterval: () => {}, pollMs: 1000, chatCommand: ['x'],
    memory: { load: () => ({}), save: () => {} },
    remote: { list, read: async () => ({ exitCode: 0, message: 'remote screen' }), tolerance: { pollEveryTicks: 3, downAfterFailures: 3 } },
  });
  return { app: made, screens, tick: () => tick() };
}
/** The side list part of the last screen: the lines naming a remote host, in screen order. */
const remoteLines = (screen: string): string[] => screen.split('\n').filter((line) => line.includes('│'))
  .map((line) => line.slice(0, line.indexOf('│')).trim()).filter((line) => /⇄|FARH|NEARH/.test(line));
const UP = ['⇄FARH WA', '⇄NEARH WB', '› FARH                   1', '⌄ NEARH                  1', '⇄nearh'];

test('policy: graphs/policies/els-remote-ls.yaml = wait 5000 ms · every 3 polls · down after 3 failures; a malformed pack throws', () => {
  expect(loadRemoteLsPolicy()).toEqual({ timeoutMs: 5000, pollEveryTicks: 3, downAfterFailures: 3 });
  expect(() => parseRemoteLsPolicy('version: 2\nremote_ls: {}')).toThrow('version must be 1');
  expect(() => parseRemoteLsPolicy('version: 1\nremote_ls:\n  timeout_ms: 0\n  poll_every_ticks: 3\n  down_after_failures: 3')).toThrow('remote_ls.timeout_ms');
});

test('a host answering in 2.3 s is up under the policy wait (it was down under the old 2 s)', async () => {
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: async () => { await Bun.sleep(2300); return Response.json({ panes: [] }); } });
  try {
    const answer = await fetchHostJson({ name: 'slow', baseUrl: `http://127.0.0.1:${server.port}` }, '/els/ls', loadRemoteLsPolicy().timeoutMs);
    expect(answer.status).toBe(200);
  } finally { server.stop(true); }
}, 15_000);

test('remote answers slow/fast in turn: asked every 3rd poll, never overlapping, and the rows keep their order and count', async () => {
  let calls = 0; let inFlight = 0; let peakInFlight = 0;
  const { app: made, screens, tick } = app(async () => {
    calls += 1; inFlight += 1; peakInFlight = Math.max(peakInFlight, inFlight);
    await Bun.sleep(calls % 2 === 1 ? 230 : 10);                  // slow, fast, slow, …
    inFlight -= 1;
    return fedAnswer('up');
  });
  await made.start(); await Bun.sleep(300);
  const first = remoteLines(screens.at(-1)!);
  expect(first).toEqual(UP);                                       // two host spaces · farh group (folded) · nearh group · gate's subtitle
  expect(calls).toBe(1);
  tick(); tick(); await Bun.sleep(20);
  expect(calls).toBe(1);                                           // polls 1·2: the other hosts are not asked
  tick(); await Bun.sleep(5);                                      // poll 3: asked (fast)
  tick(); tick(); tick(); await Bun.sleep(5);                      // poll 6 while … poll 3's answer is fast: done
  await Bun.sleep(300);
  for (let i = 0; i < 6; i += 1) { tick(); await Bun.sleep(i % 3 === 2 ? 5 : 0); }   // polls 9 and 12 come while one is slow
  await Bun.sleep(600);
  expect(peakInFlight).toBe(1);
  expect(calls).toBe(5);                                           // start + polls 3 · 6 · 9 · 12 (the one due during a slow answer runs after it)
  expect(remoteLines(screens.at(-1)!)).toEqual(first);
});

test('a host down once or twice keeps its rows as they were; the third failure in a row marks them «✕» in place; it recovers', async () => {
  let farh: 'up' | 'down' = 'up';
  const { app: made, screens, tick } = app(async () => fedAnswer(farh));
  const poll = async (): Promise<string> => { tick(); tick(); tick(); await Bun.sleep(30); return screens.at(-1)!; };
  await made.start(); await Bun.sleep(30);
  const up = remoteLines(screens.at(-1)!);
  expect(up).toEqual(UP);
  farh = 'down';
  for (const _ of [1, 2]) {
    const screen = await poll();
    expect(remoteLines(screen)).toEqual(up);                       // same rows, same order, no «✕»
    expect(screen).not.toContain('⇄farh ✕');
  }
  const down = await poll();
  const lines = remoteLines(down);
  expect(down).toContain('⇄farh ✕');                               // status line chip
  expect(lines).toEqual(['✕ ⇄FARH WA', '⇄NEARH WB', '› FARH                   1', '⌄ NEARH                  1', '⇄nearh']);   // ✕ in place
  farh = 'up';
  const back = await poll();
  expect(remoteLines(back)).toEqual(up);
  expect(back).not.toContain('⇄farh ✕');
});

test('the whole remote list failing twice keeps the rows; the third failure drops them', async () => {
  let fail = false;
  const { app: made, screens, tick } = app(async () => fail ? { exitCode: 1, message: 'els: timeout' } : fedAnswer('up'));
  await made.start(); await Bun.sleep(30);
  const up = remoteLines(screens.at(-1)!);
  fail = true;
  for (const _ of [1, 2]) { tick(); tick(); tick(); await Bun.sleep(30); expect(remoteLines(screens.at(-1)!)).toEqual(up); }
  tick(); tick(); tick(); await Bun.sleep(30);
  expect(remoteLines(screens.at(-1)!)).toEqual([]);
});

test('side list: a stale row keeps its rank (not sent to the bottom) and stays under Active only', () => {
  const rows: SpaceTabRow[] = [
    { pane: 'farh:wa/t1/pa', wsId: 'farh:wa', workspace: '⇄farh wa', title: 'review', state: 'working', remote: 'farh' },
    { pane: 'nearh:wb/t1/pb', wsId: 'nearh:wb', workspace: '⇄nearh wb', title: 'gate', state: 'idle', remote: 'nearh' },
  ];
  const stale = [{ ...rows[0]!, stale: true }, rows[1]!];
  expect(isActiveSeat(stale[0]!)).toBe(true);
  const order = (list: SpaceTabRow[], activeOnly: boolean): string[] =>
    layoutSpaceList(list, undefined, 40, 30, undefined, 0, [], undefined, 'status', undefined, undefined, new Map(), activeOnly).lines
      .map((line) => plain(line).trim()).filter((line) => /REVIEW|GATE|review|gate/.test(line) && !/⇄FARH|⇄NEARH/.test(line));
  const live = order(rows, false);
  const after = order(stale, false);
  expect(after.length).toBe(live.length);
  expect(after.findIndex((line) => /review/i.test(line))).toBe(live.findIndex((line) => /review/i.test(line)));
  expect(order(stale, true).some((line) => /review/i.test(line))).toBe(true);
});
