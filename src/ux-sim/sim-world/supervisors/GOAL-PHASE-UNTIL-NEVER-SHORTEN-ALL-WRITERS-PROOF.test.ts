import { expect, setSystemTime, test } from 'bun:test';
import { Command } from 'commander';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerPhaseCommands } from '../../../cli/op-phase-cli.js';
import { registerPulseCommands } from '../../../loops/op-pulse-cli.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { elanousStateRoot } from '../../../autopilot/state-paths.js';
import { activePhase, type CalibrationRow } from '../../../kit/op-phase/index.js';
import { adoptDelegated, appendRow, livePhasePolicy, readRows, standingTargets } from '../../../kit/op-phase/live.js';

const pin = '2027-02-28T14:59:00.000Z';
const short = '2026-12-21T15:35:00.000Z';
const now = new Date('2026-12-21T14:05:00.000Z');

test('COS stale adoption, GUARDIAN renewal and plain set cannot shorten a pin', async () => {
  const root = mkdtempSync(join(tmpdir(), 'phase-writers-'));
  const prev = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
  const tty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
  const code = process.exitCode;
  const cli = async (...args: string[]) => {
    const program = new Command();
    registerPhaseCommands(program);
    registerPulseCommands(program);
    await program.parseAsync(args, { from: 'user' });
  };
  const set = (phase: string, until: string, ...args: string[]) =>
    cli('phase', 'set', phase, '--until', until, '--why', 'planned maintenance', ...args);
  const active = (at = now) => activePhase(readRows(root), livePhasePolicy(), standingTargets(), at.getTime());
  try {
    setElanousConfigDir(root, 'flag');
    expect(elanousStateRoot()).toBe(root);
    setSystemTime(new Date('2026-12-21T14:00:00Z'));
    await set('ACCEL', short);
    setSystemTime(now);
    // Interleave the pin after COS snapshots the short window, before it commits the knob change.
    let pinned = false;
    const rec: CalibrationRow = {
      v: 1, type: 'calibration', id: 'calibration-20261221130118', at: now.toISOString(),
      decision: 'recommended', phase: 'ACCEL', by: 'COS', why: 'capacity',
      get diff() {
        if (!pinned) {
          const prior = readRows(root)[0]!;
          if (prior.type !== 'desired') throw new Error('missing initial window');
          appendRow(root, { ...prior, id: 'pin', at: now.toISOString(), until: pin, expiresAt: pin, why: 'February hold' });
          pinned = true;
        }
        return { planner: { slots: { from: 1, to: 2 } } };
      },
    };
    const adopted = adoptDelegated(root, rec, { kind: 'delegate', why: 'within caps' },
      { lands: null, greens: null }, now, { mail: () => 1 });
    expect(adopted).toMatchObject({ until: pin, expiresAt: pin, knobs: { planner: { slots: 2 } } });
    await cli('pulse', 'fast', '--for', '98m', '--by', 'GUARDIAN', '--why', 'KPI-TARGET-CAPACITY');
    expect(active().desiredId).toBe(adopted.id);
    await set('ACCEL', short);
    expect(active().until).toBe(pin);
    const refused = readRows(root).filter(r => r.type === 'refusal');
    expect(refused.map(r => [r.by, r.request.until, r.request.keptUntil])).toEqual([
      ['COS', short, pin], ['GUARDIAN', '2026-12-21T15:43:00.000Z', pin], ['OP', short, pin],
    ]);

    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: false });
    await set('ACCEL', short, '--shorten');
    expect(process.exitCode).toBe(2);
    expect(active().until).toBe(pin);
    process.exitCode = 0;
    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
    await set('ACCEL', short, '--shorten');
    expect(readRows(root).at(-1)).toMatchObject({ shortenedFrom: { until: pin }, until: short, why: 'planned maintenance' });
    expect(active(new Date(short)).phase).toBe(livePhasePolicy().defaultPhase);
    await set('ACCEL', pin);
    expect(active().until).toBe(pin);
    await set('SURGE', short);
    expect(active()).toMatchObject({ phase: 'SURGE', until: short });
  } finally {
    process.exitCode = code ?? 0;
    if (tty) Object.defineProperty(process.stdin, 'isTTY', tty);
    else Reflect.deleteProperty(process.stdin, 'isTTY');
    setSystemTime();
    if (prev) setElanousConfigDir(prev, source);
    else resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
});
