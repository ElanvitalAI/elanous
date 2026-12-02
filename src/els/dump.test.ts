import { describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFederation } from './federation.js';
import { dumpPolicyFrom, readDumpPolicy, latestLoopRows, loopIdFromCommand, matchLoopRow, dumpStamp, fileSegment, judgePane, runDump, stripAnsi, type DumpDeps, type DumpFrame, type DumpResult } from './dump.js';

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
    expect(md).toContain('| hq | OP main | p1 | OP | working | 2분 | — | export OPENAI_API_KEY=sk-*** | #41310 · claude-op/els-dump |  | — | [txt](OP/hq__OP__OP_main__p1.txt) · [ans](OP/hq__OP__OP_main__p1.ans) · [svg](OP/hq__OP__OP_main__p1.svg) |');
    expect(md).toContain('| hq | SUP | p2 | SUP | working | 40분 | — | running migration step 3 |  | ⚠ 40분 출력 없음 |');
    expect(md).toContain('| minix | HAND-17 | p9 | HAND-17 | idle | 7분 | — | 읽기 실패: unknown pane minix:w9/t9/p9 (gone) |  |  | — | — |');
    expect(md).toContain('| minix | HAND-18 | p8 | HAND-18 | idle | 1분 | — | 읽기 실패: timeout 50ms |  |  | — | — |');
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


describe('loop dump links', () => {
  test('latestLoopRows chooses newest complete dump, skips seats & unsafe paths, redacts secrets, and fails open', () => {
    const root = '/loop-dumps';
    const agent = { kind: 'loop', id: 'scout-01', address: 'HAND-17', host: 'minix', file: 'scout-01.md', state: 'live/stalled', blocker: { code: 'retry-wait', line: 'need approval sk-abcdefghijklmnopqrstuv' } };
    const badPath = { kind: 'loop', id: 'evil', address: 'EVIL', file: '../secret.md', state: 'live/alive', blocker: null };
    const read = (p: string) => {
      if (p === '/loop-dumps/20261201-130000/index.json') return null; // newest stamp still writing — fall back
      if (p === '/loop-dumps/20261201-120000/index.json') return JSON.stringify({ at: 'latest', rows: [agent, badPath, { ...agent, kind: 'seat', id: 'other', address: 'OP' }] });
      return null;
    };
    const latest = latestLoopRows(root, read, () => ['20261130-120000', 'not-a-dump', '20261201-120000', '20261201-130000']);
    expect(latest?.dir).toBe('/loop-dumps/20261201-120000');
    expect(latest?.at).toBe('latest');
    const expected = { id: 'scout-01', address: 'HAND-17', host: 'minix', file: 'scout-01.md', state: 'live/stalled', blocker: { code: 'retry-wait', line: 'need approval sk-***' } };
    expect(latest?.rows.get('scout-01')).toEqual(expected);
    expect(latest?.rows.get('HAND-17')).toEqual(expected);
    expect(latest?.rows.get('minix::scout-01')).toEqual(expected);
    expect(latest?.rows.has('OP')).toBe(false);
    expect(latest?.rows.has('evil')).toBe(false);
    expect(latestLoopRows(root, read, () => [])).toBeNull();
    expect(latestLoopRows(root, () => null, () => ['20261201-120000'])).toBeNull();
    expect(latestLoopRows(root, read, () => { throw new Error('missing'); })).toBeNull();
    expect(latestLoopRows(root, () => '{', () => ['20261201-120000'])).toBeNull();
    // Actual loop-dump-cli default directory is an ISO timestamp, not the compact els timestamp.
    expect(latestLoopRows(root, () => JSON.stringify({ at: 'iso', rows: [agent] }), () => ['2026-12-01T16-05-12-000Z'])?.at).toBe('iso');
  });

  test('loopIdFromCommand and matchLoopRow match real loop panes where seat is null', () => {
    expect(loopIdFromCommand(['eln', 'loop', 'view', 'steward-mail', '--state-root', '/tmp'])).toBe('steward-mail');
    expect(loopIdFromCommand(['loop', 'view', 'judge-butler'])).toBe('judge-butler');
    expect(loopIdFromCommand(['eln', 'loop', 'dump'])).toBeNull();
    const latest = latestLoopRows('/loop-dumps', () => JSON.stringify({
      at: '2026-12-01T08:38:05.574Z',
      rows: [
        { kind: 'loop', id: 'steward-mail', address: 'COS', host: 'hq', file: 'steward-mail.md', state: 'live/alive', blocker: { code: 'ok', line: '정상 — 마지막 행동 6분 전' } },
        { kind: 'loop', id: 'judge-butler', address: 'JUDGE-BUTLER', host: 'hq', file: 'judge-butler.md', state: 'live/stalled', blocker: { code: 'retry-wait', line: '재시도 대기 — 이유 graph run failed' } },
        { kind: 'loop', id: 'judge-butler', address: 'JUDGE-BUTLER', host: 'remote', file: 'remote--judge-butler.md', state: 'live/alive', blocker: { code: 'ok', line: '정상' } },
      ],
    }), () => ['2026-12-01T08-38-05-574Z'])!;
    // Real els loop panes have seat: null and carry the address in title/tab and id in command.
    expect(matchLoopRow({ host: 'hq', seat: null, title: 'COS', tab: 'COS' }, latest.rows)?.id).toBe('steward-mail');
    expect(matchLoopRow({ host: 'hq', seat: null, title: 'custom-label', tab: 'custom-label', command: ['loop', 'view', 'steward-mail'] }, latest.rows)?.id).toBe('steward-mail');
    expect(matchLoopRow({ host: 'hq', seat: null, title: 'JUDGE-BUTLER', tab: 'JUDGE-BUTLER' }, latest.rows)?.file).toBe('judge-butler.md');
    expect(matchLoopRow({ host: 'remote', seat: null, title: 'JUDGE-BUTLER', tab: 'JUDGE-BUTLER' }, latest.rows)?.file).toBe('remote--judge-butler.md');
  });

  test('index.md, screens.html and index.json link real seat=null loop panes with blocker badges vs ok/no-input', async () => {
    const temp = mkdtempSync(join(tmpdir(), 'els-loop-link-'));
    try {
      const loopRoot = join(temp, 'loop-dumps');
      const dir = join(loopRoot, '2026-12-01T08-38-05-574Z');
      mkdirSync(dir, { recursive: true });
      const rows = [
        { kind: 'loop', id: 'judge-butler', address: 'JUDGE-BUTLER', host: 'hq', file: 'judge-butler.md', state: 'live/stalled', blocker: { code: 'retry-wait', line: '재시도 대기 | graph run failed' } },
        { kind: 'loop', id: 'steward-mail', address: 'COS', host: 'hq', file: 'steward-mail.md', state: 'live/alive', blocker: { code: 'ok', line: '정상 — 마지막 행동 6분 전' } },
        { kind: 'loop', id: 'admin', address: 'ADMIN', host: 'hq', file: 'admin.md', state: 'live/alive', blocker: { code: 'no-input', line: '입력 없음 — KPI 충족' } },
      ];
      writeFileSync(join(dir, 'index.json'), JSON.stringify({ at: '2026-12-01T08:38:05.574Z', rows }));
      const lsWithLoops = {
        hosts: [{ name: 'hq', reach: 'local' }],
        tabs: [{ id: 't-jb', label: 'JUDGE-BUTLER' }, { id: 't-cos', label: 'COS' }, { id: 't-adm', label: 'ADMIN' }],
        panes: [
          { host: 'hq', reach: 'local', address: 'hq:w2/t-jb/p1', workspace: 'SUP', tab: 't-jb', pane: 'p1', title: 'JUDGE-BUTLER', seat: null, kind: 'eln', command: ['loop', 'view', 'judge-butler'], state: 'idle', activityState: 'idle', lastEventAtMs: NOW - ONE_MINUTE, size: { cols: 40, rows: 4 } },
          { host: 'hq', reach: 'local', address: 'hq:w1/t-cos/p2', workspace: 'OP', tab: 't-cos', pane: 'p2', title: 'COS', seat: null, kind: 'eln', state: 'idle', activityState: 'idle', lastEventAtMs: NOW - ONE_MINUTE, size: { cols: 40, rows: 4 } },
          { host: 'hq', reach: 'local', address: 'hq:w1/t-adm/p3', workspace: 'OP', tab: 't-adm', pane: 'p3', title: 'ADMIN', seat: null, kind: 'eln', state: 'idle', activityState: 'idle', lastEventAtMs: NOW - ONE_MINUTE, size: { cols: 40, rows: 4 } },
        ],
      };
      const deps: DumpDeps = {
        list: async () => ({ exitCode: 0, message: JSON.stringify(lsWithLoops) }),
        frame: async () => ({ ok: true, plain: 'loop view ok\n', ansi: 'loop view ok\n', coloured: false }),
        now: () => NOW,
        mkdir: (p) => mkdirSync(p, { recursive: true }),
        write: (p, content) => writeFileSync(p, content),
      };
      const result = await runDump(deps, { root: join(temp, 'els'), loopRoot, policy: POLICY }) as DumpResult;
      const md = readFileSync(join(result.dir, 'index.md'), 'utf8');
      const jbPath = join(dir, 'judge-butler.md');
      const cosPath = join(dir, 'steward-mail.md');
      const admPath = join(dir, 'admin.md');
      expect(md).toContain(`[judge-butler](${jbPath}) ✋ [retry-wait] 재시도 대기 \\| graph run failed`);
      expect(md).toContain(`[steward-mail](${cosPath}) · [ok] 정상 — 마지막 행동 6분 전`);
      expect(md).not.toContain(`[steward-mail](${cosPath}) ✋`);
      expect(md).toContain(`[admin](${admPath}) · [no-input] 입력 없음 — KPI 충족`);
      expect(md).not.toContain(`[admin](${admPath}) ✋`);
      const supHtml = readFileSync(join(result.dir, 'SUP', 'screens.html'), 'utf8');
      expect(supHtml).toContain('<th>루프</th>');
      expect(supHtml).toContain(`<a href="${jbPath}">judge-butler</a> ✋ [retry-wait] 재시도 대기 | graph run failed`);
      const json = JSON.parse(readFileSync(join(result.dir, 'index.json'), 'utf8'));
      expect(json.panes.find((p: { tab: string }) => p.tab === 'JUDGE-BUTLER').loop).toEqual({
        id: 'judge-butler', address: 'JUDGE-BUTLER', host: 'hq', file: jbPath, at: '2026-12-01T08:38:05.574Z',
        state: 'live/stalled', blocker: { code: 'retry-wait', line: '재시도 대기 | graph run failed' },
      });
      // blocker=null renders bare link without badge
      writeFileSync(join(dir, 'index.json'), JSON.stringify({ rows: [{ ...rows[0], blocker: null }] }));
      await runDump(deps, { root: join(temp, 'els'), loopRoot, policy: POLICY });
      const noBlocker = readFileSync(join(result.dir, 'index.md'), 'utf8');
      expect(noBlocker).toContain(`[judge-butler](${jbPath}) |`);
      expect(noBlocker).not.toContain(`[judge-butler](${jbPath}) ✋`);
    } finally { rmSync(temp, { recursive: true, force: true }); }
  });

  test('missing or empty loop root leaves unmatched rows and JSON identical', async () => {
    const temp = mkdtempSync(join(tmpdir(), 'els-loop-empty-'));
    try {
      const a = fakeDeps(); const b = fakeDeps();
      await runDump(a, { root: '/dumps', policy: POLICY });
      await runDump(b, { root: '/dumps', loopRoot: temp, policy: POLICY });
      expect(b.files.get('/dumps/20261201-160512/index.md')).toBe(a.files.get('/dumps/20261201-160512/index.md'));
      expect(b.files.get('/dumps/20261201-160512/index.json')).toBe(a.files.get('/dumps/20261201-160512/index.json'));
      expect(a.files.get('/dumps/20261201-160512/index.md')).toContain('| 경고 | 루프 | 화면 |');
      expect(readdirSync(temp)).toEqual([]);
    } finally { rmSync(temp, { recursive: true, force: true }); }
  });
});
