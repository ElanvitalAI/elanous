import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCodexFetcher } from './fetchers/codex.js';
import { createQuotaSignalDecisionReader, readQuotaSignalSnapshot, writeQuotaSignal } from './codex-reset-credit-state.js';

describe('Codex usage to window account signal', () => {
  test('a fake app-server response persists the limiting brand window for the measured home', async () => {
    const root = mkdtempSync(join(tmpdir(), 'codex-window-signal-'));
    const now = Date.now();
    const soon = now + 60_000;
    const later = now + 600_000;
    try {
      await createCodexFetcher({
        codexHome: '/synthetic/account-a', quotaSignalStorage: { root },
        fetchImpl: async () => ({ rateLimits: {
          primary: { usedPercent: 80, windowDurationMins: 300, resetsAt: Math.ceil(soon / 1000) },
          secondary: { usedPercent: 20, windowDurationMins: 10080, resetsAt: Math.ceil(later / 1000) },
        } }),
      }).fetch();
      expect(readQuotaSignalSnapshot(Date.now(), '/synthetic/account-a', { root })).toMatchObject({
        fresh: true, usedPercent: 80, resetsAtMs: Math.ceil(soon / 1000) * 1000,
      });
      expect(readQuotaSignalSnapshot(Date.now(), '/synthetic/account-b', { root })).toEqual({ fresh: false });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('a legacy signal without reset time and an expired reset remain unknown', async () => {
    const root = mkdtempSync(join(tmpdir(), 'codex-window-legacy-'));
    try {
      await createCodexFetcher({
        codexHome: '/synthetic/account-a', quotaSignalStorage: { root },
        fetchImpl: async () => ({ rateLimits: { primary: { usedPercent: 40, windowDurationMins: 300 } } }),
      }).fetch();
      expect(readQuotaSignalSnapshot(Date.now(), '/synthetic/account-a', { root }).resetsAtMs).toBeUndefined();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('an unknown reset never outranks a known reset at equal usage, and a corrupt read fails explicitly', async () => {
    const root = mkdtempSync(join(tmpdir(), 'codex-window-tie-'));
    const soon = Math.ceil((Date.now() + 60_000) / 1000) * 1000;
    try {
      await createCodexFetcher({
        codexHome: '/synthetic/account-a', quotaSignalStorage: { root },
        fetchImpl: async () => ({ rateLimits: {
          primary: { usedPercent: 50, windowDurationMins: 300 },
          secondary: { usedPercent: 50, windowDurationMins: 10080, resetsAt: soon / 1000 },
        } }),
      }).fetch();
      expect(readQuotaSignalSnapshot(Date.now(), '/synthetic/account-a', { root }).resetsAtMs).toBe(soon);
      const signal = readdirSync(join(root, 'budget')).find((name) => name.startsWith('codex-quota-signal-'));
      expect(signal).toBeDefined();
      writeFileSync(join(root, 'budget', signal!), '{broken');
      expect(() => readQuotaSignalSnapshot(Date.now(), '/synthetic/account-a', { root })).toThrow('codex quota signal file corrupt');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('clamps a 30-second skew and re-observes a rejected one-hour skew on the next decision', () => {
    const root = mkdtempSync(join(tmpdir(), 'codex-window-skew-'));
    try {
      const home = join(root, 'account');
      const now = Date.parse('2026-12-07T12:00:00Z');
      writeQuotaSignal(undefined, 66, home, { root });
      const dir = join(root, 'budget');
      const file = join(dir, readdirSync(dir).find(name => name.startsWith('codex-quota-signal-'))!);
      const state = JSON.parse(readFileSync(file, 'utf8'));
      const setTime = (observedAt: string) => writeFileSync(file, JSON.stringify({ ...state, observedAt }));
      const decision = () => createQuotaSignalDecisionReader(now, (at, path) => readQuotaSignalSnapshot(at, path, { root }));

      setTime('2026-12-07T12:00:30Z');
      expect(readQuotaSignalSnapshot(now, home, { root })).toEqual({ observedAtMs: now, fresh: true, usedPercent: 66 });
      setTime('2026-12-07T13:00:00Z');
      expect(() => readQuotaSignalSnapshot(now, home, { root })).toThrow('codex quota signal observation invalid');
      expect(decision()(home)).toEqual({ fresh: false });
      setTime('2026-12-07T12:00:00Z');
      expect(decision()(home)).toEqual({ observedAtMs: now, fresh: true, usedPercent: 66 });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('one decision shares a snapshot across two paths to the same normalized home', () => {
    const root = mkdtempSync(join(tmpdir(), 'codex-window-alias-'));
    try {
      const home = join(root, 'home');
      const alias = join(root, 'alias');
      mkdirSync(home);
      symlinkSync(home, alias);
      let reads = 0;
      const reader = createQuotaSignalDecisionReader(Date.now(), () => {
        reads += 1;
        return { fresh: true, usedPercent: reads * 10 };
      });
      expect(reader(home).usedPercent).toBe(10);
      expect(reader(alias).usedPercent).toBe(10);
      expect(reads).toBe(1);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('GUARDIAN-STATE-STALE-CREDITS: a signal whose window reset already passed is unknown — never «100 %» or «reached»', async () => {
    // 12-02: an owner home's 11-30 «used 100 %» outlived the codex reset and kept the team account out of the seat picker
    const root = mkdtempSync(join(tmpdir(), 'codex-window-passed-'));
    const soon = Math.ceil((Date.now() + 60_000) / 1000) * 1000;
    try {
      await createCodexFetcher({
        codexHome: '/synthetic/account-a', quotaSignalStorage: { root },
        fetchImpl: async () => ({ rateLimits: { primary: { usedPercent: 100, windowDurationMins: 10080, resetsAt: soon / 1000 } } }),
      }).fetch();
      expect(readQuotaSignalSnapshot(Date.now(), '/synthetic/account-a', { root })).toMatchObject({ fresh: true, usedPercent: 100, resetsAtMs: soon });
      const after = readQuotaSignalSnapshot(soon + 60_000, '/synthetic/account-a', { root });
      expect([after.fresh, after.usedPercent, after.reached, after.resetsAtMs]).toEqual([true, undefined, undefined, undefined]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
