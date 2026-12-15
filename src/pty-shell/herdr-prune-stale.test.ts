import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { checkRetirement, retirementPolicy as policy } from './occam-retirement-check.js';
import { retirementGaps } from './herdr-prune-stale.js';
import { createHerdrAgentReporter } from './herdr-agent-report.js';

const env = { HERDR_ENV: '1', HERDR_PANE_ID: 'wM:p7' };

describe('TUI-HERDR-EXIT-RACE startup prune', () => {
  test('releases a stale custom agent before registering the new TUI session', () => {
    const calls: Array<{ argv: string[]; sync: boolean }> = [];
    const events: string[] = [];
    const reporter = createHerdrAgentReporter({
      env, sessionId: 'new-session', now: () => 100, pruneStaleOnStart: true,
      seqStore: { read: () => 90, write: () => {} },
      run: (argv, opts) => { calls.push({ argv, sync: opts.sync }); return { ok: true }; },
      log: (event) => events.push(event),
    })!;

    reporter.start();

    expect(calls.map(({ argv }) => argv.slice(0, 3))).toEqual([
      ['pane', 'release-agent', 'wM:p7'],
      ['pane', 'report-agent', '--source'],
      ['pane', 'report-agent-session', '--source'],
    ]);
    const pruneSeq = Number(calls[0].argv[calls[0].argv.indexOf('--seq') + 1]);
    expect(pruneSeq).toBeGreaterThan(90);
    expect(Number.isSafeInteger(pruneSeq)).toBe(true);
    expect(calls.map(({ sync }) => sync)).toEqual([true, false, false]);
    expect(events).toContain('startup-prune-complete');
    reporter.release();
  });

  test('prune failure is observed but does not suppress fresh registration', () => {
    const calls: string[] = [];
    const events: string[] = [];
    const reporter = createHerdrAgentReporter({
      env, sessionId: 'new-session', now: () => 100, pruneStaleOnStart: true,
      seqStore: { read: () => undefined, write: () => {} },
      run: (argv) => { calls.push(argv[1]); return { ok: argv[1] !== 'release-agent', stderr: 'unavailable' }; },
      log: (event) => events.push(event),
    })!;

    reporter.start();

    expect(calls).toEqual(['release-agent', 'report-agent', 'report-agent-session']);
    expect(events).toContain('startup-prune-failed');
    reporter.release();
  });

  test('next start replaces a SIGKILL-stale custom agent in the same pane', () => {
    let active: { session: string; seq: number } | undefined;
    const run = (argv: string[]) => {
      const seq = Number(argv[argv.indexOf('--seq') + 1]);
      if (argv[1] === 'release-agent') {
        if (active && seq > active.seq) active = undefined;
      } else if (argv[1] === 'report-agent' && seq > (active?.seq ?? -1)) {
        active = { session: argv[argv.indexOf('--agent-session-id') + 1] ?? '', seq };
      }
      return { ok: true };
    };
    const seqStore = { read: () => undefined, write: () => {} };
    const previous = createHerdrAgentReporter({
      env, sessionId: 'crashed-session', now: () => 100, pruneStaleOnStart: true, seqStore, run,
    })!;
    previous.start();
    expect(active?.session).toBe('crashed-session');
    // SIGKILL: no reporter.release(), so herdr retains its last custom-agent record.
    const restarted = createHerdrAgentReporter({
      env, sessionId: 'restarted-session', now: () => 200, pruneStaleOnStart: true, seqStore, run,
    })!;

    restarted.start();

    expect(active?.session).toBe('restarted-session');
    restarted.release();
  });
});

test('OCCAM retirement rejects unrelated decision-watch receipts even when the PID is absent', () => {
  expect(retirementGaps({
    targetPids: [process.pid],
    events: [
      { kind: 'pid-probe', pid: process.pid, state: 'absent' },
      { kind: 'bootout', unit: 'decision-watch', rc: 0 },
      { kind: 'archive', unit: 'other', rc: 0 },
      { kind: 'health', unit: 'auditor', healthy: true },
      { kind: 'health', unit: 'decision-bus', healthy: true },
    ],
  })).toEqual(['archive']);
});

test('OCCAM checks the configured roster, local receipts, archive digest and fresh live reports', () => {
  const root = mkdtempSync(join(tmpdir(), 'occam-'));
  const put = (path: string, value: unknown) => {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  };
  try {
    const now = Date.now();
    const at = new Date(now).toISOString();
    const check = () => checkRetirement(root, () => 'absent', now).gaps;
    expect(check()).toEqual(['bootout', 'archive', 'health:auditor', 'health:decision-bus']);
    const plist = '<plist><dict><key>Label</key><string>decision-watch</string></dict></plist>';
    const receipt = { host: hostname(), unit: 'decision-watch', bootoutRc: 0, archiveRc: 0,
      sha256: createHash('sha256').update(plist).digest('hex') };
    put(policy.receipt, receipt);
    put(policy.plist, plist);
    put(policy.auditor, { at, graph: 'supervisor-auditor-agent', kpiOk: true, failed: [] });
    const bus = { at, dryRun: false, ledger: { failed: 0 }, docs: { failed: 0 } };
    put(policy.bus, bus);
    expect(check()).toEqual([]);
    const seen: number[] = [];
    const result = checkRetirement(root, pid => {
      seen.push(pid);
      return pid === policy.sweepPid ? 'unknown' : 'present';
    }, now);
    expect(seen).toEqual([...policy.pids, policy.sweepPid]);
    expect(result.gaps).toEqual(seen.map(pid => `pid:${pid}`));
    put(policy.receipt, { ...receipt, host: 'another-host' });
    expect(check()).toEqual(['bootout', 'archive']);
    put(policy.receipt, { ...receipt, bootoutRc: 1 });
    put(policy.plist, 'changed');
    put(policy.bus, { ...bus, dryRun: true });
    put(policy.auditor, '{');
    expect(check()).toEqual(['bootout', 'archive', 'health:auditor', 'health:decision-bus']);
    put(policy.bus, { ...bus, at: new Date(0).toISOString() });
    expect(check()).toContain('health:decision-bus');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
