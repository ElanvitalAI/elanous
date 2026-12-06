import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync, statSync, unlinkSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateHandTurn } from '../kit/hand/contract.js';
import { resolveAgyBinPath } from './client.js';
import { agyBinCandidatePaths, agyBinPolicy, firstAgyBinCandidate, probeAgyBin } from './agy-bin-policy.js';
import { classifyHandFailure } from './acp-hand-event-adapter.js';
import { runAcpHandTurn } from './acp-hand-runner.js';
import { judgeHandTurnReceipt } from '../graph-runner/capability-providers/hand-mission.js';

test('held candidate is reaped and skipped for a responding candidate', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-gate-'));
  const held = join(dir, 'held'); const good = join(dir, 'good'); const pidfile = join(dir, 'pid');
  writeFileSync(held, `#!/bin/sh\necho $$ > '${pidfile}'\nexec /bin/sleep 30\n`, { mode: 0o755 });
  writeFileSync(good, '#!/bin/sh\necho 1.5.25\n', { mode: 0o755 });
  try {
    const logs: string[] = [];
    const result = await resolveAgyBinPath({ id: 'agy', command: 'agy', extraBinCandidates: [held, good] }, { configuredPath: null, installRoots: [], env: { PATH: dir }, homedir: dir }, 1000, line => logs.push(line));
    expect(result).toMatchObject({ ok: true, path: good });
    expect(logs.some(line => line.includes(`skipped=${held}`) && line.includes('reason=gatekeeper-held'))).toBe(true);
    expect(logs.some(line => line.includes(`selected=${good}`) && line.includes(held))).toBe(true);
    const pid = Number(readFileSync(pidfile, 'utf8'));
    expect(() => process.kill(pid, 0)).toThrow();
  } finally { try { process.kill(Number(readFileSync(pidfile, 'utf8')), 'SIGKILL'); } catch {} rmSync(dir, { recursive: true, force: true }); }
});

test('resolver retries a held binary after cache expiry when external hold is lifted', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-recovery-'));
  const held = join(dir, 'held'); const good = join(dir, 'good');
  const hold = join(dir, 'hold'); const pidfile = join(dir, 'pid');
  writeFileSync(hold, 'held');
  writeFileSync(held, `#!/bin/sh\nif [ -f '${hold}' ]; then echo $$ > '${pidfile}'; exec /bin/sleep 30; fi\necho 1.5.25\n`, { mode: 0o755 });
  writeFileSync(good, '#!/bin/sh\necho 1.5.25\n', { mode: 0o755 });
  const spec = { id: 'agy', command: 'agy', extraBinCandidates: [held, good] };
  const opts = { configuredPath: null, installRoots: [], env: { PATH: dir }, homedir: dir };
  try {
    const before = statSync(held);
    const logs: string[] = [];
    expect(await resolveAgyBinPath(spec, opts, 1000, line => logs.push(line))).toMatchObject({ ok: true, path: good });
    expect(logs.join('\n')).toContain('gatekeeper-held');
    expect(() => process.kill(Number(readFileSync(pidfile, 'utf8')), 0)).toThrow();
    unlinkSync(hold);
    const after = statSync(held);
    expect([after.mtimeMs, after.size]).toEqual([before.mtimeMs, before.size]);
    await Bun.sleep(1100);
    expect(await resolveAgyBinPath(spec, opts, 1000)).toMatchObject({ ok: true, path: held });
  } finally {
    try { process.kill(Number(readFileSync(pidfile, 'utf8')), 'SIGKILL'); } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
});

test('policy orders the vendor copy before brew copies', async () => {
  expect(agyBinPolicy().candidates).toEqual(['~/.local/bin/agy', '/opt/homebrew/bin/agy', '/usr/local/bin/agy']);
  expect(agyBinPolicy().timeoutMs).toBe(8000);
});

test('all held candidates are classified gatekeeper, without starting ACP', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-all-held-'));
  const bin = join(dir, 'held'); const pidfile = join(dir, 'pid'); const acpfile = join(dir, 'acp');
  writeFileSync(bin, `#!/bin/sh\nif [ "$1" != '--version' ]; then echo started > '${acpfile}'; fi\necho $$ > '${pidfile}'\nexec /bin/sleep 30\n`, { mode: 0o755 });
  try {
    let failure: unknown;
    try { await resolveAgyBinPath({ id: 'agy', command: 'agy', extraBinCandidates: [bin] }, { configuredPath: null, installRoots: [], env: { PATH: dir }, homedir: dir }, 1000); } catch (e) { failure = e; }
    expect(classifyHandFailure(failure).class).toBe('gatekeeper');
    expect(() => readFileSync(acpfile)).toThrow();
    expect(() => process.kill(Number(readFileSync(pidfile, 'utf8')), 0)).toThrow();
  } finally { try { process.kill(Number(readFileSync(pidfile, 'utf8')), 'SIGKILL'); } catch {} rmSync(dir, { recursive: true, force: true }); }
});

test('probe results are cached until mtime changes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-cache-'));
  const bin = join(dir, 'bin'); const count = join(dir, 'count');
  writeFileSync(bin, `#!/bin/sh\necho x >> '${count}'\nexit 0\n`, { mode: 0o755 });
  try {
    expect(await probeAgyBin(bin, 1000)).toBe('ok');
    expect(await probeAgyBin(bin, 1000)).toBe('ok');
    expect(readFileSync(count, 'utf8')).toBe('x\n');
    const next = new Date(Date.now() + 10000); utimesSync(bin, next, next);
    expect(await probeAgyBin(bin, 1000)).toBe('ok');
    expect(readFileSync(count, 'utf8')).toBe('x\nx\n');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('real hand reports gatekeeper without starting ACP when its only candidate is held', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-hand-held-'));
  const bin = join(dir, 'agy'); const pidfile = join(dir, 'pid'); const acpfile = join(dir, 'acp');
  writeFileSync(bin, `#!/bin/sh\nif [ "$1" != '--version' ]; then echo started > '${acpfile}'; fi\necho $$ > '${pidfile}'\nexec /bin/sleep 30\n`, { mode: 0o755 });
  try {
    const events: unknown[] = [];
    const result = await runAcpHandTurn({ spec: { id: 'agy', label: 'test', command: bin, args: ['acp'], npmPackage: '', npmVersion: '', transport: 'acp' }, cwd: dir, env: { PATH: dir, HOME: dir }, prompt: 'test', emit: (type, payload) => events.push({ type, ...(payload as Record<string, unknown>) }), handshakeTimeoutMs: 15000 });
    expect(result.failure?.class).toBe('gatekeeper');
    validateHandTurn(events);
    const judgment = judgeHandTurnReceipt({ missionId: 'm', turnId: 't', events }, 1, 'agy');
    expect(judgment).toMatchObject({ verdict: 'retryable-failure', receipt: { verified: true, failureClass: 'gatekeeper' } });
    // 출처: #43184 — fails well inside the 15s handshake budget (no 60s handshake wait)
    expect(result.durationMs).toBeLessThan(15000);
    expect(() => readFileSync(acpfile)).toThrow();
    expect(() => process.kill(Number(readFileSync(pidfile, 'utf8')), 0)).toThrow();
  } finally { try { process.kill(Number(readFileSync(pidfile, 'utf8')), 'SIGKILL'); } catch {} rmSync(dir, { recursive: true, force: true }); }
}, 20000);

test('held probe is cached and a changed mtime launches a fresh probe', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-held-cache-'));
  const bin = join(dir, 'bin'); const count = join(dir, 'count');
  writeFileSync(bin, `#!/bin/sh\necho x >> '${count}'\nexec /bin/sleep 30\n`, { mode: 0o755 });
  try {
    expect(await probeAgyBin(bin, 1000)).toBe('gatekeeper-held');
    expect(await probeAgyBin(bin, 1000)).toBe('gatekeeper-held');
    expect(readFileSync(count, 'utf8')).toBe('x\n');
    const next = new Date(Date.now() + 10000); utimesSync(bin, next, next);
    expect(await probeAgyBin(bin, 1000)).toBe('gatekeeper-held');
    expect(readFileSync(count, 'utf8')).toBe('x\nx\n');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 10000);

test('one candidate list: ~ expands per home and the first executable candidate wins', async () => {
  const home = mkdtempSync(join(tmpdir(), 'agy-home-'));
  try {
    expect(agyBinCandidatePaths(home)[0]).toBe(join(home, '.local', 'bin', 'agy'));
    mkdirSync(join(home, '.local', 'bin'), { recursive: true });
    writeFileSync(join(home, '.local', 'bin', 'agy'), '#!/bin/sh\necho 1.5.25\n', { mode: 0o755 });
    expect(firstAgyBinCandidate(home)).toBe(join(home, '.local', 'bin', 'agy'));
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('several held candidates cost one launch timeout, not one each — all children reaped', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-many-held-'));
  const bins = ['a', 'b', 'c'].map(n => join(dir, n));
  for (const b of bins) writeFileSync(b, `#!/bin/sh\necho $$ > '${b}.pid'\nexec /bin/sleep 30\n`, { mode: 0o755 });
  try {
    const started = Date.now();
    let failure: unknown;
    try { await resolveAgyBinPath({ id: 'agy', command: 'agy', extraBinCandidates: bins }, { configuredPath: null, installRoots: [], env: { PATH: dir }, homedir: dir }, 1000); } catch (e) { failure = e; }
    const elapsed = Date.now() - started;
    expect(classifyHandFailure(failure).class).toBe('gatekeeper');
    // 출처: #43184 — three held copies probed together finish near one 1s launch timeout (sequential would be 3s+)
    expect(elapsed).toBeLessThan(2500);
    for (const b of bins) expect(() => process.kill(Number(readFileSync(`${b}.pid`, 'utf8')), 0)).toThrow();
  } finally {
    for (const b of bins) { try { process.kill(Number(readFileSync(`${b}.pid`, 'utf8')), 'SIGKILL'); } catch {} }
    rmSync(dir, { recursive: true, force: true });
  }
}, 10000);

test('hand entry: three held copies → class gatekeeper inside one launch timeout, no ACP start, every child reaped', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-hand-many-held-'));
  const bins = ['a', 'b', 'c'].map(n => join(dir, n)); const acpfile = join(dir, 'acp');
  for (const b of bins) writeFileSync(b, `#!/bin/sh\nif [ "$1" != '--version' ]; then echo started > '${acpfile}'; fi\necho $$ > '${b}.pid'\nexec /bin/sleep 30\n`, { mode: 0o755 });
  try {
    const events: unknown[] = [];
    const result = await runAcpHandTurn({ spec: { id: 'agy', label: 'test', command: 'agy-absent', args: ['acp'], npmPackage: '', npmVersion: '', transport: 'acp', extraBinCandidates: bins }, cwd: dir, env: { PATH: dir, HOME: dir }, prompt: 'test', emit: (type, payload) => events.push({ type, ...(payload as Record<string, unknown>) }), handshakeTimeoutMs: 15000 });
    expect(result.failure?.class).toBe('gatekeeper');
    validateHandTurn(events);
    // 출처: #43184 — the policy launch timeout (8s) once for all three held copies, well inside the 15s handshake budget
    expect(result.durationMs).toBeLessThan(12000);
    expect(() => readFileSync(acpfile)).toThrow();
    for (const b of bins) expect(() => process.kill(Number(readFileSync(`${b}.pid`, 'utf8')), 0)).toThrow();
  } finally {
    for (const b of bins) { try { process.kill(Number(readFileSync(`${b}.pid`, 'utf8')), 'SIGKILL'); } catch {} }
    rmSync(dir, { recursive: true, force: true });
  }
}, 20000);

test('once a candidate is chosen, later probes still running are killed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-leftover-'));
  const good = join(dir, 'good'); const later = join(dir, 'later'); const pidfile = join(dir, 'pid');
  writeFileSync(good, '#!/bin/sh\necho 1.5.25\n', { mode: 0o755 });
  writeFileSync(later, `#!/bin/sh\necho $$ > '${pidfile}'\nexec /bin/sleep 30\n`, { mode: 0o755 });
  try {
    expect(await resolveAgyBinPath({ id: 'agy', command: 'agy', extraBinCandidates: [good, later] }, { configuredPath: null, installRoots: [], env: { PATH: dir }, homedir: dir }, 5000)).toMatchObject({ ok: true, path: good });
    expect(() => process.kill(Number(readFileSync(pidfile, 'utf8')), 0)).toThrow();
  } finally { try { process.kill(Number(readFileSync(pidfile, 'utf8')), 'SIGKILL'); } catch {} rmSync(dir, { recursive: true, force: true }); }
});

test('a pick that kills its leftover probe does not poison a concurrent caller sharing that probe', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-shared-'));
  const good = join(dir, 'good'); const slow = join(dir, 'slow');
  writeFileSync(good, '#!/bin/sh\necho 1.5.25\n', { mode: 0o755 });
  writeFileSync(slow, '#!/bin/sh\n/bin/sleep 0.3\necho 1.5.25\n', { mode: 0o755 });
  const opts = { configuredPath: null, installRoots: [], env: { PATH: dir }, homedir: dir };
  try {
    const [first, second] = await Promise.all([
      resolveAgyBinPath({ id: 'agy', command: 'agy', extraBinCandidates: [good, slow] }, opts, 5000),
      resolveAgyBinPath({ id: 'agy', command: 'agy', extraBinCandidates: [slow] }, opts, 5000),
    ]);
    expect(first).toMatchObject({ ok: true, path: good });
    expect(second).toMatchObject({ ok: true, path: slow });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
