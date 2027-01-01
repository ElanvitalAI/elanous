import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateImageReadinessPendingPath, gateImageReadinessSignalPath, readGateImageReadinessSignal, releaseReadiness, waitForGateImageT60,
  type ReleaseReadinessDeps } from './release-readiness.js';
import { writeSixLineReceipt } from '../../src/release-loop/rehearsal-six-lines.js';
import { setElanousConfigDir, resetElanousConfigDir } from '../../src/elanous-config-dir.js';
import { setSchedule } from '../../src/release-loop/release-schedule.js';
import { addItem, listChecklist } from '../../src/release-loop/checklist.js';
import { debug } from '../../src/debug/log.js';
import { spyOn } from 'bun:test';
import { parse as yaml } from 'yaml';
import { readGraphFile } from '../../src/graph-v2/graph-document.js';

const version = '0.2.6';
const clear = { ok: true, red: [], undecided: [], blocked: [], moved: [], knownIssues: [] };
const blocked = { ...clear, ok: false, red: ['K13'] };

function fixture(run: (dir: string, deps: ReleaseReadinessDeps, write: (name: string, value: unknown) => void) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'release-readiness-'));
  const dir = join(root, 'release', version);
  mkdirSync(dir, { recursive: true });
  const write = (name: string, value: unknown) => writeFileSync(join(dir, name), JSON.stringify(value));
  try { run(dir, { ledgerRoot: root, checklist: () => clear }, write); }
  finally { rmSync(root, { recursive: true, force: true }); }
}

test('publishedAt takes precedence over a live lock and checklist without calling the gate', () => fixture((_dir, deps, write) => {
  write('release.json', { version, publishedAt: '2026-09-30T10:00:00Z' });
  write('run.lock', { pid: process.pid });
  expect(releaseReadiness(version, { ...deps, checklist: () => { throw new Error('not reached'); } })).toEqual({
    ready: false, reason: 'already-published', details: '2026-09-30T10:00:00Z',
  });
}));

test('a prepared record without publishedAt and a live PID prevent the checklist', () => fixture((_dir, deps, write) => {
  write('release.json', { version, preparedAt: 'now' });
  write('run.lock', { pid: process.pid });
  expect(releaseReadiness(version, { ...deps, checklist: () => { throw new Error('not reached'); } })).toEqual({
    ready: false, reason: 'already-running', details: String(process.pid),
  });
}));

test('missing lock, dead PID and malformed PID are absent; checklist determines readiness', () => fixture((dir, deps, write) => {
  expect(releaseReadiness(version, deps)).toEqual({ ready: true, reason: 'ready', details: clear });
  expect(existsSync(join(deps.ledgerRoot!, 'release/features.sqlite'))).toBe(false);
  write('run.lock', { pid: 12345 });
  expect(releaseReadiness(version, { ...deps, isPidAlive: () => false })).toEqual({ ready: true, reason: 'ready', details: clear });
  for (const pid of [0, -1, '12345', 1.5, null]) {
    write('run.lock', { pid });
    expect(releaseReadiness(version, { ...deps, isPidAlive: () => { throw new Error('invalid PID probed'); } })).toEqual({ ready: true, reason: 'ready', details: clear });
  }
  for (const value of ['not json', 'null']) {
    writeFileSync(join(dir, 'run.lock'), value);
    expect(releaseReadiness(version, deps)).toEqual({ ready: true, reason: 'ready', details: clear });
  }
}));

test('checklist-blocked retains the full gate result after an absent lock', () => fixture((_dir, deps) => {
  expect(releaseReadiness(version, { ...deps, checklist: () => blocked })).toEqual({ ready: false, reason: 'checklist-blocked', details: blocked });
}));

test('version rejects path traversal before reading the ledger', () => fixture((_dir, deps) => {
  expect(() => releaseReadiness('../0.2.6', deps)).toThrow('release version must be x.y.z');
}));

test('주입 시계가 컷 전이면 before-cut · 정확히 컷 시각이면 기존 체크리스트 판정', () => fixture((_dir, deps) => {
  setElanousConfigDir(deps.ledgerRoot!);
  const log = spyOn(debug, 'log').mockImplementation(() => {});
  try {
    setSchedule(version, { cutAt: '2026-10-03T08:00+09:00', landBy: '2026-10-03T06:30+09:00' }, 'OP');
    const early = { ...deps, now: () => new Date('2026-10-02T22:59:00Z'), checklist: () => { throw new Error('gate reached before cut'); } };
    expect(releaseReadiness(version, early)).toEqual({ ready: false, reason: 'before-cut', details: 'before-cut (10-03(토) 08:00 KST)' });
    expect(log).toHaveBeenCalledWith('release.schedule', 'countdown-held', expect.objectContaining({
      version, cutAt: '2026-10-02T23:00:00.000Z', landBy: '2026-10-02T21:30:00.000Z', eta: '2026-10-02T23:00:00.000Z',
      holdReason: 'cut-time-constraint',
    }));
    expect(releaseReadiness(version, { ...deps, allowBeforeCut: true, now: () => new Date('2026-10-02T22:59:00Z') }))
      .toEqual({ ready: true, reason: 'ready', details: clear });
    expect(log).toHaveBeenCalledWith('release.schedule', 'countdown-planned', expect.objectContaining({
      version, expectedEta: '2026-10-02T23:00:00.000Z', phase: 'pre-cut',
    }));
    expect(releaseReadiness(version, { ...deps, now: () => new Date('2026-10-02T23:00:00Z') })).toEqual({ ready: true, reason: 'ready', details: clear });
    expect(releaseReadiness(version, { ...deps, now: () => new Date('2026-10-02T23:00:00Z'), checklist: () => blocked })).toEqual({ ready: false, reason: 'checklist-blocked', details: blocked });
  } finally { log.mockRestore(); resetElanousConfigDir(); }
}));

test('해당 판 일정이 없으면 다른 판에 컷이 있어도 기존 판정 유지', () => fixture((_dir, deps) => {
  setElanousConfigDir(deps.ledgerRoot!);
  try {
    setSchedule('0.2.7', { cutAt: '2099-10-03T08:00+09:00' }, 'OP');
    expect(releaseReadiness(version, { ...deps, now: () => new Date('2026-10-02T22:59:00Z') })).toEqual({ ready: true, reason: 'ready', details: clear });
    expect(releaseReadiness(version, { ...deps, checklist: () => blocked })).toEqual({ ready: false, reason: 'checklist-blocked', details: blocked });
  } finally { resetElanousConfigDir(); }
}));

test('GATE-ENTRY-ALIGN: past the landing deadline readiness lets non-P0 yellows through and blocks on P0 yellows', () => fixture((_dir, deps) => {
  setElanousConfigDir(deps.ledgerRoot!);
  try {
    setSchedule(version, { cutAt: '2026-10-03T08:00+09:00', landBy: '2026-10-03T06:30+09:00' }, 'OP');
    addItem(version, { id: 'LATE', title: 'Missed deadline', owner: 'TC', priority: 'P1' });
    const real = { ledgerRoot: deps.ledgerRoot, now: () => new Date('2026-10-02T23:00:00Z') };
    expect(releaseReadiness(version, real)).toMatchObject({ ready: true, reason: 'ready', details: { moved: ['LATE'], undecided: [] } });
    addItem(version, { id: 'URGENT', title: 'P0 open', owner: 'TC', priority: 'P0' });
    expect(releaseReadiness(version, real)).toMatchObject({ ready: false, reason: 'checklist-blocked', details: { blocked: ['URGENT'] } });
    // Readiness only judges — nothing is carried to the next version.
    expect(listChecklist(version).items.map((item) => item.id)).toEqual(['LATE', 'URGENT']);
  } finally { resetElanousConfigDir(); }
}));

test('GATE-ENTRY-ALIGN: before the landing deadline an undecided non-P0 yellow still blocks readiness', () => fixture((_dir, deps) => {
  setElanousConfigDir(deps.ledgerRoot!);
  try {
    setSchedule(version, { cutAt: '2026-10-03T06:00+09:00', landBy: '2026-10-03T08:30+09:00' }, 'OP');
    addItem(version, { id: 'WAIT', title: 'Before deadline', priority: 'P1' });
    expect(releaseReadiness(version, { ledgerRoot: deps.ledgerRoot, now: () => new Date('2026-10-02T22:00:00Z') })).toMatchObject({ ready: false, reason: 'checklist-blocked', details: { undecided: ['WAIT'] } });
  } finally { resetElanousConfigDir(); }
}));

test('image T-60 readiness signal is run- and cut-bound; absent or mismatched evidence stays unknown', () => fixture((dir, deps) => {
  const path = gateImageReadinessSignalPath(deps.ledgerRoot!, version);
  expect(path).toBe(join(dir, 'image-readiness.json'));
  expect(readGateImageReadinessSignal(path, { runId: 'run-1', cutCommit: 'a'.repeat(40) }))
    .toEqual({ status: 'unknown', reason: 'signal-missing' });
  writeFileSync(path, JSON.stringify({ schemaVersion: 1, status: 'ready', runId: 'run-1', cutCommit: 'a'.repeat(40),
    imageDigest: `sha256:${'b'.repeat(64)}`, eligiblePools: ['gate-pool-a'], checkedAt: '2026-11-07T03:00:00.000Z' }));
  expect(readGateImageReadinessSignal(path, { runId: 'run-1', cutCommit: 'a'.repeat(40) }).status).toBe('ready');
  expect(readGateImageReadinessSignal(path, { runId: 'run-2', cutCommit: 'a'.repeat(40) }))
    .toEqual({ status: 'unknown', reason: 'run-mismatch' });
  expect(readGateImageReadinessSignal(path, { runId: 'run-1', cutCommit: 'c'.repeat(40) }))
    .toEqual({ status: 'unknown', reason: 'commit-mismatch' });
}));

test('RC-READINESS-PATH: a prerelease version gets the literal image-readiness paths; anything else is still rejected', () => {
  expect(gateImageReadinessSignalPath('/ledger', '0.3.29-rc.0')).toBe('/ledger/release/0.3.29-rc.0/image-readiness.json');
  expect(gateImageReadinessPendingPath('/ledger', '0.3.29-rc.0')).toBe('/ledger/release/0.3.29-rc.0/image-readiness.pending');
  expect(gateImageReadinessSignalPath('/ledger', '0.3.29')).toBe('/ledger/release/0.3.29/image-readiness.json');
  for (const garbage of ['../0.3.29', '0.3.29-rc.0/../x', '0.3.29-rc', '0.3.29-evil.0', '0.3.29-rc.01', 'v0.3.29', '']) {
    expect(() => gateImageReadinessSignalPath('/ledger', garbage)).toThrow('release version must be x.y.z');
    expect(() => gateImageReadinessPendingPath('/ledger', garbage)).toThrow('release version must be x.y.z');
  }
});

test('RC-READINESS-COUNTDOWN: an rc without a schedule row is past its cut — ready at once, no wait', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-image-rc-'));
  const rcVersion = '0.3.29-rc.0';
  const runId = 'run-rc';
  const cutCommit = 'abcdef0123456789abcdef0123456789abcdef01';
  const digest = 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  const signalPath = gateImageReadinessSignalPath(root, rcVersion);
  const instant = new Date('2026-11-18T16:15:00.000Z');
  try {
    mkdirSync(join(root, 'release', rcVersion), { recursive: true });
    writeFileSync(signalPath, JSON.stringify({ schemaVersion: 1, status: 'ready', runId, cutCommit, imageDigest: digest,
      eligiblePools: ['gate-pool-a'], checkedAt: '2026-11-18T16:10:00.000Z' }));
    const result = await waitForGateImageT60({ runId, input: { version: rcVersion }, outputs: { 'version-release': {
      commit: cutCommit, gateImagePrebuild: { outcome: 'built', runId, cutCommit, digest, eligiblePools: ['gate-pool-a'] },
    } } }, { ledgerRoot: root, now: () => instant, sleep: async () => { throw new Error('rc countdown must not wait'); } });
    expect(result).toEqual({ version: '0.3.29-rc.0', runId: 'run-rc', cutCommit, eta: '2026-11-18T16:15:00.000Z',
      signalPath: join(root, 'release', '0.3.29-rc.0', 'image-readiness.json') });
    expect(JSON.parse(readFileSync(join(root, 'release', rcVersion, 'readiness-countdown.json'), 'utf8')))
      .toMatchObject({ phase: 'ready', eta: '2026-11-18T16:15:00.000Z', holdReason: null, runId: 'run-rc' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('RC-READINESS-COUNTDOWN: an rc without a schedule row still holds on a missing image signal', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-image-rc-hold-'));
  let sleeps = 0;
  try {
    await expect(waitForGateImageT60({ runId: 'run-rc', input: { version: '0.3.29-rc.0' },
      outputs: { 'version-release': { commit: 'abcdef0123456789abcdef0123456789abcdef01' } } }, { ledgerRoot: root,
      now: () => new Date('2026-11-18T16:15:00.000Z'),
      sleep: async () => { sleeps++; throw new Error('held'); } })).rejects.toThrow('held');
    expect(sleeps === 1).toBe(true);
    expect(JSON.parse(readFileSync(join(root, 'release', '0.3.29-rc.0', 'readiness-countdown.json'), 'utf8')))
      .toMatchObject({ phase: 'hold', eta: null, holdReason: 'image-t60:signal-missing' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('RELEASE-COUNTDOWN-IN-GRAPH: a stable version without a schedule row holds SCHEDULE_MISSING instead of failing the graph', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-image-stable-'));
  try {
    await expect(waitForGateImageT60({ runId: 'run-stable', input: { version: '0.3.29' },
      outputs: { 'version-release': { commit: 'abcdef0123456789abcdef0123456789abcdef01' } } }, { ledgerRoot: root,
      sleep: async () => { throw new Error('held'); } })).rejects.toThrow('held');
    expect(JSON.parse(readFileSync(join(root, 'release', '0.3.29', 'countdown.json'), 'utf8')).holds.map((hold: { code: string }) => hold.code))
      .toEqual(['SCHEDULE_MISSING', 'IMAGE_NOT_READY']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('T-minus image hold reads the real signal contract, waits through cutAt, then releases', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-image-t60-'));
  const countdownVersion = '0.3.7';
  const runId = 'run-countdown';
  const cutCommit = 'a'.repeat(40);
  const signalPath = gateImageReadinessSignalPath(root, countdownVersion);
  const cutAt = '2026-11-07T03:05:00.000Z';
  let currentCutAt = cutAt;
  let instant = new Date('2026-11-07T03:00:00.000Z');
  let sleeps = 0;
  let unknownEta: unknown = 'not-observed';
  const eventStates: Array<{ phase: string; eta: string | null; holdReason: string | null }> = [];
  const log = spyOn(debug, 'log').mockImplementation((_category, event) => {
    if (event === 'countdown-cut-time-changed') {
      const state = JSON.parse(readFileSync(join(root, 'release', countdownVersion, 'readiness-countdown.json'), 'utf8')) as typeof eventStates[number];
      eventStates.push({ phase: state.phase, eta: state.eta, holdReason: state.holdReason });
    }
  });
  const writeSignal = (signalRunId: string) => writeFileSync(signalPath, JSON.stringify({ schemaVersion: 1, status: 'ready',
    runId: signalRunId, cutCommit, imageDigest: `sha256:${'b'.repeat(64)}`, eligiblePools: ['gate-pool-a'], checkedAt: instant.toISOString() }));
  try {
    setSchedule(countdownVersion, { cutAt }, 'OP', root);
    const result = await waitForGateImageT60({ runId, input: { version: countdownVersion }, outputs: {
      'cut-branch': { outcome: 'ok', commit: cutCommit },
      'gate-image-prebuild': { outcome: 'ok', commit: cutCommit, gateImagePrebuild: { outcome: 'built', runId, cutCommit,
        digest: `sha256:${'b'.repeat(64)}`, eligiblePools: ['gate-pool-a'] } },
    } }, {
      ledgerRoot: root, now: () => instant,
      sleep: async () => {
        sleeps++;
        if (sleeps === 1) unknownEta = JSON.parse(readFileSync(join(root, 'release', countdownVersion, 'readiness-countdown.json'), 'utf8')).eta;
        if (sleeps === 1) { writeSignal('other-run'); currentCutAt = '2026-11-07T03:06:00.000Z'; setSchedule(countdownVersion, { cutAt: currentCutAt }, 'OP', root); }
        if (sleeps === 2) { writeSignal(runId); instant = new Date('2026-11-07T03:04:00.000Z'); }
        if (sleeps === 3) { currentCutAt = '2026-11-07T03:07:00.000Z'; setSchedule(countdownVersion, { cutAt: currentCutAt }, 'OP', root); }
        if (sleeps === 4) { currentCutAt = '2026-11-07T03:03:00.000Z'; setSchedule(countdownVersion, { cutAt: currentCutAt }, 'OP', root); }
      },
      pollMilliseconds: 1000,
    });
    expect(result).toMatchObject({ version: countdownVersion, runId, cutCommit, eta: instant.toISOString(), signalPath });
    expect(sleeps).toBe(4);
    expect(unknownEta).toBeNull();
    expect(log).toHaveBeenCalledWith('release.schedule', 'countdown-hold', expect.objectContaining({
      version: countdownVersion, eta: null, reason: 'image-t60:signal-missing',
    }));
    expect(log.mock.calls.filter((call) => call[0] === 'release.schedule' && call[1] === 'countdown-cut-time-changed')).toHaveLength(3);
    expect(log).toHaveBeenCalledWith('release.schedule', 'countdown-cut-time-changed', {
      version: countdownVersion, runId, fromCutAt: cutAt, cutAt: '2026-11-07T03:06:00.000Z',
      observedAt: '2026-11-07T03:00:00.000Z', eta: null, phase: 'hold', holdReason: 'image-t60:run-mismatch',
    });
    expect(log).toHaveBeenCalledWith('release.schedule', 'countdown-cut-time-changed', {
      version: countdownVersion, runId, fromCutAt: '2026-11-07T03:07:00.000Z', cutAt: currentCutAt,
      observedAt: '2026-11-07T03:04:00.000Z', eta: instant.toISOString(), phase: 'ready', holdReason: null,
    });
    expect(eventStates).toEqual([
      { phase: 'hold', eta: null, holdReason: 'image-t60:run-mismatch' },
      { phase: 'countdown', eta: '2026-11-07T03:07:00.000Z', holdReason: 'cut-time-constraint' },
      { phase: 'ready', eta: '2026-11-07T03:04:00.000Z', holdReason: null },
    ]);
    expect(log).toHaveBeenCalledWith('release.schedule', 'countdown-cut-time-changed', {
      version: countdownVersion, runId, fromCutAt: '2026-11-07T03:06:00.000Z', cutAt: '2026-11-07T03:07:00.000Z',
      observedAt: '2026-11-07T03:04:00.000Z', eta: '2026-11-07T03:07:00.000Z', phase: 'countdown', holdReason: 'cut-time-constraint',
    });
    expect(JSON.parse(readFileSync(join(root, 'release', countdownVersion, 'readiness-countdown.json'), 'utf8')))
      .toMatchObject({ phase: 'ready', eta: result.eta, holdReason: null, runId, cutCommit });
  } finally { log.mockRestore(); rmSync(root, { recursive: true, force: true }); }
  expect(existsSync(root)).toBe(false);
});

test('0.3.6 skips the image signal but holds graph progress until cutAt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-image-036-'));
  let instant = new Date('2026-11-07T03:04:00.000Z');
  let sleeps = 0;
  let cutAt = '2026-11-07T03:05:00.000Z';
  try {
    setSchedule('0.3.6', { cutAt }, 'OP', root);
    const result = await waitForGateImageT60({ runId: 'run-036', input: { version: '0.3.6' },
      outputs: { 'version-release': { commit: 'a'.repeat(40) } } }, {
      ledgerRoot: root, readSignal: () => { throw new Error('0.3.6 must not read the new signal'); },
      now: () => instant,
      sleep: async () => {
        sleeps++;
        if (sleeps === 1) { instant = new Date(cutAt); cutAt = '2026-11-07T03:06:00.000Z'; setSchedule('0.3.6', { cutAt }, 'OP', root); }
        else instant = new Date(cutAt);
      },
      pollMilliseconds: 1000,
    });
    expect(result).toEqual({ version: '0.3.6', runId: 'run-036', cutCommit: 'a'.repeat(40), eta: cutAt, signalPath: '' });
    expect(sleeps).toBe(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the production release graph routes every version through the cut-time readiness node', () => {
  const graph = readGraphFile(join(import.meta.dir, '../../graphs/release/release-loop.yaml')) as {
    nodes: Array<{ node_id: string; recipe?: string }>;
    edges: Array<{ from: string; map?: Record<string, string> }>;
  };
  const recipes = yaml(readFileSync(join(import.meta.dir, '../../graphs/release/recipes.yaml'), 'utf8')) as Record<string, { command?: string; timeout_ms?: number }>;
  expect(graph.edges.find((edge) => edge.from === 'cut-branch')?.map).toEqual({
    ok: 'gate-image-prebuild', fail: 'failed', error: 'failed',
  });
  expect(graph.edges.find((edge) => edge.from === 'gate-image-prebuild')?.map).toEqual({
    ok: 'readiness-countdown', fail: 'failed', error: 'failed',
  });
  expect(graph.edges.find((edge) => edge.from === 'readiness-countdown')?.map?.ok).toBe('traffic-cut-start');
  expect(recipes['readiness-countdown']?.command).toBe('bun scripts/release-loop/release-readiness.ts --image-t60-hold');
  expect(recipes['readiness-countdown']?.timeout_ms).toBe(0);
  expect(graph.nodes.find((node) => node.node_id === 'readiness-countdown')?.recipe).toBe('cmd:readiness-countdown');
});

// DESKTOP-SIX-LINES-REAL-APP: from 0.4.26 the rehearsal six-lines table gates ready.
test('0.4.26 with no six-lines receipts is six-lines-blocked — the honest «못 잼» table, all twelve lines missing', () => {
  const root = mkdtempSync(join(tmpdir(), 'release-readiness-six-'));
  const v = '0.4.26';
  const dir = join(root, 'release', v);
  mkdirSync(dir, { recursive: true });
  try {
    const verdict = releaseReadiness(v, { ledgerRoot: root, checklist: () => clear });
    expect(verdict.ready).toBe(false);
    expect(verdict).toMatchObject({ reason: 'six-lines-blocked' });
    if (!verdict.ready && verdict.reason === 'six-lines-blocked') {
      expect(verdict.details.missing).toHaveLength(12);
      expect(verdict.details.missing).toContain('mac/build');
      expect(verdict.details.missing).toContain('windows/uninstall');
      const rendered = verdict.details.table.rows.map(row => `${row.system}:${row.machine}`).join(',');
      expect(rendered).toBe('mac:false,windows:false');
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('0.4.26 becomes ready once all twelve measured lines land; 0.4.25 is never six-lines-blocked', () => {
  const root = mkdtempSync(join(tmpdir(), 'release-readiness-six-'));
  const v = '0.4.26';
  const dir = join(root, 'release', v);
  mkdirSync(dir, { recursive: true });
  try {
    for (const system of ['mac', 'windows'] as const) {
      for (const line of ['build', 'sign', 'install', 'launch', 'update', 'uninstall'] as const) {
        writeSixLineReceipt(join(dir, 'rehearsal', 'six-lines'), {
          version: v, system, line, at: '2026-12-24T09:00:00Z', evidence: `real-app:${system}/${line}`,
        });
      }
    }
    expect(releaseReadiness(v, { ledgerRoot: root, checklist: () => clear })).toEqual({ ready: true, reason: 'ready', details: clear });
    const old = join(root, 'release', '0.4.25');
    mkdirSync(old, { recursive: true });
    expect(releaseReadiness('0.4.25', { ledgerRoot: root, checklist: () => clear })).toEqual({ ready: true, reason: 'ready', details: clear });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
