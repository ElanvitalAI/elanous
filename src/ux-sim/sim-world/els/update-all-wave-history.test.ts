import { expect, test } from 'bun:test';
import { appendFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { AUDIT_MAX_BYTES } from '../../../kit/audit-ledger/index.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileWaveIo, newWave, readUpdateAllWaveHistory } from '../../../els/update-all-wave.js';
import { simCli } from '../../in-process-cli.js';

const root = () => mkdtempSync(join(tmpdir(), 'wave-history-'));

test('finished wave survives overwrite; unfinished and duplicate saves do not append', () => {
  const dir = root();
  try {
    const io = fileWaveIo(dir);
    const w = newWave(new Date('2026-12-07T00:00:00Z'), 'cli');
    w.rows = [
      { tab: 'one', seat: 'OP', result: 'failed', detail: '', cause: 'baton-timeout' },
      { tab: 'two', seat: 'TC', result: 'failed', detail: '', cause: 'baton-timeout' },
      { tab: 'three', seat: 'MK', result: 'failed', detail: '', cause: 'other' },
    ];
    w.rc = 1; w.reason = 'operator-seat-required';
    io.write(w); w.phase = 'waiting'; io.write(w);
    expect(readUpdateAllWaveHistory(dir, 10)).toEqual([]);
    w.phase = 'failed'; io.write(w); fileWaveIo(dir).write(w);
    const next = newWave(new Date('2026-12-07T01:00:00Z'), 'cli');
    io.write(next);
    expect(JSON.parse(readFileSync(join(dir, 'els/update-all/wave.json'), 'utf8'))).toEqual(next);
    expect(io.read()).toEqual(next);
    const history = readUpdateAllWaveHistory(dir, 10);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ waveId: w.waveId, rc: 1, reason: 'operator-seat-required',
      rows: [{ target: 'one', ok: false, cause: 'baton-timeout' }, { target: 'two', ok: false, cause: 'baton-timeout' }, { target: 'three', ok: false, cause: 'other' }],
      causeCounts: { 'baton-timeout': 2, other: 1 } });
    expect(readUpdateAllWaveHistory(dir, 0)).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('rotated generations are read oldest first and invalid lines are ignored', () => {
  const dir = root();
  try {
    const io = fileWaveIo(dir); const a = newWave(new Date('2026-12-07T00:00:00Z'), 'cli'); a.phase = 'done'; io.write(a);
    const path = join(dir, 'els/update-all/history.jsonl'); appendFileSync(path, ' '.repeat(AUDIT_MAX_BYTES));
    const b = newWave(new Date('2026-12-07T01:00:00Z'), 'cli'); b.phase = 'done';
    b.rows = [{ tab: 'updated', seat: 'OP', result: 'updated', detail: '' }, { tab: 'skipped', seat: 'TC', result: 'skipped', detail: '' }];
    io.write(b);
    expect(readUpdateAllWaveHistory(dir, 1)[0]?.rows).toEqual([{ target: 'updated', ok: true, cause: null }, { target: 'skipped', ok: true, cause: null }]);
    writeFileSync(path, readFileSync(path, 'utf8') + '{bad\n');
    expect(readUpdateAllWaveHistory(dir, 2).map(row => row.startedAt)).toEqual(['2026-12-07T00:00:00.000Z', '2026-12-07T01:00:00.000Z']);
    expect(readUpdateAllWaveHistory(dir, 1).map(row => row.startedAt)).toEqual(['2026-12-07T01:00:00.000Z']);
    io.write(a); expect(readUpdateAllWaveHistory(dir, 10)).toHaveLength(2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('failed append preserves completed snapshot and blocks replacement until recovery', () => {
  const dir = root();
  try {
    const path = join(dir, 'els/update-all/history.jsonl'); mkdirSync(path, { recursive: true });
    const io = fileWaveIo(dir);
    const wave = newWave(new Date('2026-12-07T00:00:00Z'), 'cli'); wave.phase = 'failed';
    wave.rows = [{ tab: 'one', seat: 'OP', result: 'failed', detail: '', cause: 'baton-timeout' }];
    expect(() => io.write(wave)).toThrow();
    const next = newWave(new Date('2026-12-07T01:00:00Z'), 'cli');
    expect(() => io.write(next)).toThrow();
    expect(io.read()?.phase).toBe('failed');
    rmSync(path, { recursive: true }); io.write(next);
    expect(io.read()?.waveId).toBe(next.waveId);
    expect(readUpdateAllWaveHistory(dir, 10)).toMatchObject([{ waveId: wave.waveId, causeCounts: { 'baton-timeout': 1 } }]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('same timestamp distinct waves and legacy snapshot', () => {
  const dir = root();
  try {
    const io = fileWaveIo(dir); const now = new Date('2026-12-07T00:00:00Z');
    const a = newWave(now, 'cli'); const b = newWave(now, 'cli');
    expect(a.waveId).not.toBe(b.waveId);
    a.phase = 'done'; b.phase = 'failed'; io.write(a); io.write(a); io.write(b); io.write(b);
    expect(readUpdateAllWaveHistory(dir, 10).map(x => x.waveId)).toEqual([a.waveId!, b.waveId!]);
    const legacy = newWave(new Date('2026-12-06T00:00:00Z'), 'cli');
    delete legacy.waveId; legacy.phase = 'done'; io.write(legacy);
    expect(io.read()?.startedAt).toBe(legacy.startedAt);
    io.write(io.read()!);
    expect(readUpdateAllWaveHistory(dir, 10).map(x => x.waveId)).toEqual([a.waveId!, b.waveId!, legacy.startedAt]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('concurrent processes append one record for the same completed wave', async () => {
  const dir = root();
  try {
    const wave = newWave(new Date('2026-12-07T00:00:00Z'), 'cli'); wave.phase = 'done';
    const modulePath = join(process.cwd(), 'src/els/update-all-wave.ts');
    const script = `import {fileWaveIo} from ${JSON.stringify(modulePath)}; import {existsSync,writeFileSync} from 'node:fs';
      const [dir, wave, n] = process.argv.slice(1); writeFileSync(dir + '/ready' + n, '');
      while (!existsSync(dir + '/go')) Bun.sleepSync(5); fileWaveIo(dir).write(JSON.parse(wave));`;
    const children = [0, 1].map(n => Bun.spawn([process.execPath, '-e', script, dir, JSON.stringify(wave), String(n)], { stdout: 'pipe', stderr: 'pipe' }));
    const deadline = Date.now() + 10000;
    while (!existsSync(join(dir, 'ready0')) || !existsSync(join(dir, 'ready1'))) {
      if (Date.now() > deadline) throw new Error('children did not become ready');
      await Bun.sleep(10);
    }
    writeFileSync(join(dir, 'go'), '');
    const codes = await Promise.all(children.map(child => child.exited));
    expect(codes).toEqual([0, 0]);
    expect(readUpdateAllWaveHistory(dir, 10).map(x => x.waveId)).toEqual([wave.waveId!]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 20000);

test('three real scenes run in the CLI test universe', async () => {
  const dir = root();
  try {
    for (const id of ['UPDATE-ALL-WAVE-HISTORY', 'UPDATE-ALL-WAVE-IN-PROGRESS', 'UPDATE-ALL-WAVE-EVENT']) {
      for (const seed of [1, 2, 3]) {
        const runId = `${id}-${seed}`;
        const result = await simCli(['sim', 'world', 'run', 'els', '--only', id, '--seed', String(seed), '--run-id', runId],
          { mode: 'spawn', stateRoot: dir, configRoot: join(dir, 'config'), allowPaths: [['sim', 'world', 'run']], timeoutMs: 60000 });
        const summary = JSON.parse(readFileSync(join(dir, 'sim-world', runId, 'summary.json'), 'utf8'));
        expect({ id, seed, exitCode: result.exitCode, ok: summary.ok, verdict: summary.scenarios[0]?.verdict }).toEqual({ id, seed, exitCode: 0, ok: true, verdict: 'pass' });
      }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 240000);
