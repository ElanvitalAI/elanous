import { describe, expect, test } from 'bun:test';
import { createFederation } from './federation.js';
import { dumpPolicyFrom, readDumpPolicy, dumpStamp, fileSegment, judgePane, runDump, stripAnsi, type DumpDeps, type DumpFrame, type DumpResult } from './dump.js';

// ELS-DUMP (대표 12-01 16:0x) — the literals of `els dump`: two fake hosts (minix up · gone down) beside this host, the activity
// table in index.md, the per-space folders and screens.html, the space filter, secrets masked, timeouts and vanished panes.

const NOW = new Date(2026, 11, 1, 16, 5, 12).getTime();
const ONE_MINUTE = 60_000;

const LS = {
  hosts: [{ name: 'hq', reach: 'local' }, { name: 'minix', reach: 'up' }, { name: 'gone', reach: 'down', reason: 'connect ECONNREFUSED' }],
  tabs: [{ id: 't1', label: 'OP main' }, { id: 't2', label: 'SUP' }],
  panes: [
    { host: 'hq', reach: 'local', address: 'hq:w1/t1/p1', workspace: 'OP', tab: 't1', pane: 'p1', title: 'OP', seat: 'OP', kind: 'shell', state: 'idle', activityState: 'working', lastEventAtMs: NOW - 2 * ONE_MINUTE, size: { cols: 40, rows: 4 }, git: { branch: 'claude-op/els-dump' } },
    { host: 'hq', reach: 'local', address: 'hq:w2/t2/p2', workspace: 'SUP', tab: 't2', pane: 'p2', title: 'SUP', seat: 'SUP', kind: 'shell', state: 'idle', activityState: 'working', lastEventAtMs: NOW - 40 * ONE_MINUTE, size: { cols: 40, rows: 4 } },
    { host: 'minix', reach: 'up', address: 'minix:w9/t9/p9', ws: 'w9', workspace: 'OP', tab: 't9', pane: 'p9', title: 'HAND-17', seat: 'HAND-17', kind: 'shell', state: 'idle', activityState: 'idle', lastEventAtMs: NOW - 7 * ONE_MINUTE, size: { cols: 40, rows: 4 } },
    { host: 'minix', reach: 'up', address: 'minix:w9/t8/p8', ws: 'w9', workspace: 'OP', tab: 't8', pane: 'p8', title: 'HAND-18', seat: 'HAND-18', kind: 'shell', state: 'idle', activityState: 'idle', lastEventAtMs: NOW - 1 * ONE_MINUTE, size: { cols: 40, rows: 4 } },
  ],
};

// the knobs as the pack would give them (independent literal: 15 min stale · 50 ms pane read · 1 s host budget · 4 reads)
const POLICY = dumpPolicyFrom({ stale_min: 15, pane_timeout_ms: 50, host_budget_ms: 1000, reads_per_host: 4 });

const SCREENS: Record<string, DumpFrame | 'hang'> = {
  'hq:w1/t1/p1': { ok: true, plain: 'building PR #41310\nexport OPENAI_API_KEY=sk-abcdefghijklmnopqrstuv\n$ ', ansi: '\x1b[32mbuilding PR #41310\x1b[0m\nexport OPENAI_API_KEY=sk-abcdefghijklmnopqrstuv\n$ ', coloured: true },
  'hq:w2/t2/p2': { ok: true, plain: 'running migration step 3\n', ansi: 'running migration step 3\n', coloured: false },
  'minix:w9/t9/p9': { ok: false, error: 'unknown pane minix:w9/t9/p9 (gone)' },
  'minix:w9/t8/p8': 'hang',
};

function fakeDeps(): DumpDeps & { files: Map<string, string>; logs: { event: string; data: Record<string, unknown> }[] } {
  const files = new Map<string, string>();
  const logs: { event: string; data: Record<string, unknown> }[] = [];
  return {
    files, logs,
    list: async () => ({ exitCode: 0, message: JSON.stringify(LS) }),
    frame: (address) => {
      const screen = SCREENS[address];
      if (screen === 'hang') return new Promise(() => {});
      return Promise.resolve(screen ?? { ok: false, error: 'no such pane' });
    },
    now: () => NOW,
    mkdir: () => {},
    write: (path, content) => { files.set(path, content); },
    log: (event, data) => { logs.push({ event, data }); },
  };
}

describe('els dump — two fake hosts (one down) beside this host', () => {
  test('index.md: host summary first, then one section per space with the activity rows', async () => {
    const deps = fakeDeps();
    const result = await runDump(deps, { root: '/dumps', policy: POLICY }) as DumpResult;
    expect(result.dir).toBe('/dumps/20261201-160512');
    const md = deps.files.get('/dumps/20261201-160512/index.md')!;
    expect(md).toContain('호스트 3 · pane 4 · down 1 · 멈춤 의심 1 · 읽기 실패 2');
    expect(md).toContain('| hq | local | 1 | 0 | 1 | 0 | 0 |  |');
    expect(md).toContain('| minix | up | 0 | 0 | 0 | 0 | 2 |  |');
    expect(md).toContain('| gone | down | 0 | 0 | 0 | 0 | 0 | connect ECONNREFUSED |');
    expect(md).toContain('## 공간 OP');
    expect(md).toContain('## 공간 SUP');
    expect(md).toContain('| hq | OP main | p1 | OP | working | 2분 | — | export OPENAI_API_KEY=sk-*** | #41310 · claude-op/els-dump |  | [txt](OP/hq__OP__OP_main__p1.txt) · [ans](OP/hq__OP__OP_main__p1.ans) · [svg](OP/hq__OP__OP_main__p1.svg) |');
    expect(md).toContain('| hq | SUP | p2 | SUP | working | 40분 | — | running migration step 3 |  | ⚠ 40분 출력 없음 |');
    expect(md).toContain('| minix | HAND-17 | p9 | HAND-17 | idle | 7분 | — | 읽기 실패: unknown pane minix:w9/t9/p9 (gone) |  |  | — |');
    expect(md).toContain('| minix | HAND-18 | p8 | HAND-18 | idle | 1분 | — | 읽기 실패: timeout 50ms |  |  | — |');
    // the OP section lists the local and the remote OP panes together
    const op = md.slice(md.indexOf('## 공간 OP'), md.indexOf('## 공간 SUP'));
    expect(op).toContain('| hq | OP main |');
    expect(op).toContain('| minix | HAND-17 |');
  });

  test('screen files: .ans keeps the colours, .txt is plain, .svg is drawn, secrets masked in every one', async () => {
    const deps = fakeDeps();
    await runDump(deps, { root: '/dumps', policy: POLICY });
    const ans = deps.files.get('/dumps/20261201-160512/OP/hq__OP__OP_main__p1.ans')!;
    const txt = deps.files.get('/dumps/20261201-160512/OP/hq__OP__OP_main__p1.txt')!;
    const svg = deps.files.get('/dumps/20261201-160512/OP/hq__OP__OP_main__p1.svg')!;
    expect(ans.startsWith('\x1b[32mbuilding PR #41310\x1b[0m\n')).toBe(true);
    expect(txt).toBe('building PR #41310\nexport OPENAI_API_KEY=sk-***\n$ \n');
    expect(ans).not.toContain('sk-abcdefghijklmnopqrstuv');
    expect(svg.startsWith('<svg') || svg.startsWith('<?xml')).toBe(true);
    expect(svg).not.toContain('sk-abcdefghijklmnopqrstuv');
    const html = deps.files.get('/dumps/20261201-160512/OP/screens.html')!;
    expect(html).toContain('<h1>OP — 20261201-160512</h1>');
    expect(html).toContain('<td>minix</td><td>HAND-17</td>');
    expect(html).toContain('<figcaption>hq · OP main · p1 · working</figcaption><div class="shot"><svg');
    expect(deps.files.has('/dumps/20261201-160512/SUP/screens.html')).toBe(true);
    expect(deps.files.has('/dumps/20261201-160512/index.json')).toBe(true);
  });

  test('one space only (--ws SUP): same layout, only that space and its folder', async () => {
    const deps = fakeDeps();
    const result = await runDump(deps, { root: '/dumps', spaces: ['SUP'], policy: POLICY }) as DumpResult;
    expect(result.summary).toEqual({ hosts: 3, panes: 1, down: 1, stuck: 1, unread: 0 });
    const md = deps.files.get('/dumps/20261201-160512/index.md')!;
    expect(md).toContain('호스트 3 · pane 1 · down 1 · 멈춤 의심 1 · 공간 SUP');
    expect(md).toContain('## 공간 SUP');
    expect(md).not.toContain('## 공간 OP');
    expect([...deps.files.keys()].filter((p) => p.includes('/OP/'))).toEqual([]);
    expect(deps.logs).toEqual([{ event: 'els.dump', data: { dir: '/dumps/20261201-160512', hosts: 3, panes: 1, down: 1, stuck: 1, unread: 0, spaces: ['SUP'] } }]);
  });

  test('--host minix keeps only that host', async () => {
    const deps = fakeDeps();
    const result = await runDump(deps, { root: '/dumps', hosts: ['minix'], policy: POLICY }) as DumpResult;
    expect(result.hosts.map((h) => h.host)).toEqual(['minix']);
    expect(result.panes.map((p) => p.address)).toEqual(['minix:w9/t9/p9', 'minix:w9/t8/p8']);
  });

  test('a list failure is the answer, nothing written', async () => {
    const deps: DumpDeps = { ...fakeDeps(), list: async () => ({ exitCode: 1 as const, message: 'els: server not running' }) };
    expect(await runDump(deps, { root: '/dumps', policy: POLICY })).toEqual({ error: 'els: server not running' });
  });
});

describe('els dump — pure parts', () => {
  test('the shipped pack reads (graphs/policies/els-dump.yaml) and a malformed one throws', () => {
    expect(readDumpPolicy()).toEqual({ staleMin: 15, paneTimeoutMs: 6000, hostBudgetMs: 45000, readsPerHost: 4 });
    expect(() => dumpPolicyFrom({ stale_min: 0, pane_timeout_ms: 1, host_budget_ms: 1, reads_per_host: 1 })).toThrow('els-dump: stale_min must be a positive number');
  });

  test('stamp, file segments, ANSI strip', () => {
    expect(dumpStamp(NOW)).toBe('20261201-160512');
    expect(fileSegment('OP main/2')).toBe('OP_main_2');
    expect(fileSegment('공간:한글')).toBe('공간_한글');
    expect(stripAnsi('\x1b[1;31mred\x1b[0m plain')).toBe('red plain');
  });

  test('an approval menu is ✋ (stuck) even while the server says working', () => {
    const judged = judgePane({ address: 'hq:w/t/p', activityState: 'working', lastEventAtMs: NOW - ONE_MINUTE }, 'Do you want to proceed?\n❯ 1. Yes\n  2. No\n', NOW, 15);
    expect(judged.state).toBe('blocked');
    expect(judged.warn).toBe('✋ approval');
    expect(judged.bucket).toBe('stuck');
  });
});

describe('federation.frame — the coloured screen on any host', () => {
  const fed = createFederation({
    localHost: 'hq',
    askLocal: async (request) => ({ exitCode: 0, message: request.op === 'read' && (request as { ansi?: boolean }).ansi ? '\x1b[1mlocal\x1b[0m' : 'local' }),
    registry: { hosts: [{ name: 'newer', baseUrl: 'http://newer.ts.net:8790' }, { name: 'older', baseUrl: 'http://older.ts.net:8790' }], rejected: [] },
    fetchJson: async (host, path) => {
      if (!path.startsWith('/els/read?ansi=1&address=')) return { status: 404, body: { error: 'not found' } };
      if (host.name === 'newer') return { status: 200, body: { screen: 'remote', frame: '\x1b[31mremote\x1b[0m' } };
      return { status: 200, body: { screen: 'remote plain' } };
    },
  });
  test('local: plain + the attach frame · newer host: its frame · older host (no frame): the plain screen, coloured false', async () => {
    expect(await fed.frame('hq:w1/t1/p1')).toEqual({ ok: true, plain: 'local', ansi: '\x1b[1mlocal\x1b[0m', coloured: true });
    expect(await fed.frame('newer:w1/t1/p1')).toEqual({ ok: true, plain: 'remote', ansi: '\x1b[31mremote\x1b[0m', coloured: true });
    expect(await fed.frame('older:w1/t1/p1')).toEqual({ ok: true, plain: 'remote plain', ansi: 'remote plain', coloured: false });
    expect(await fed.frame('nowhere:w1/t1/p1')).toEqual({ ok: false, error: 'host nowhere is not registered in els/hosts.json' });
  });
});
