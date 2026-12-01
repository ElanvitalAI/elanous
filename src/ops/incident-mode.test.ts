import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runIncidentCli } from '../cli/incident-cli.js';
import {
  checkIncidentFreeze,
  checkIncidentReportDue,
  defaultIncidentModePolicyPath,
  loadIncidentModePolicy,
  shouldBatchInfoMailDuringIncident,
} from './incident-mode.js';

const REPO = resolve(import.meta.dir, '../..');
const POLICY_PATH = defaultIncidentModePolicyPath(REPO);
const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('INCIDENT-MODE', () => {
  test('full open -> freeze/batch -> assign -> 10m report cadence -> close & retro lifecycle', () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'incident-mode-'));
    dirs.push(stateRoot);
    const policy = loadIncidentModePolicy(POLICY_PATH);
    expect(policy.reportCadenceMinutes).toBe(10);

    const mails: Array<{ to: string; kind: string; body: string }> = [];
    const notifications: string[] = [];
    let clockMs = Date.parse('2026-12-01T08:00:00Z');
    const deps = {
      stateRoot,
      policyPath: POLICY_PATH,
      defaultSeat: 'OP',
      seats: ['TC', 'DSP', 'REL'],
      postMail: (m: { to: string; kind: 'alert'; body: string }) => mails.push({ to: m.to, kind: m.kind, body: m.body }),
      notify: (line: string) => notifications.push(line),
      now: () => new Date(clockMs),
    };

    // Normal ops before open
    expect(checkIncidentFreeze(stateRoot, 'land').frozen).toBe(false);
    expect(checkIncidentFreeze(stateRoot, 'rail').frozen).toBe(false);
    expect(shouldBatchInfoMailDuringIncident(stateRoot, policy, { kind: 'info' })).toBe(false);

    // Open incident via CLI
    const opened = runIncidentCli(
      ['open', '--id', 'incident-0800', '--commander', 'TC', '--summary', 'landing train stalled', '--cell', 'HOTFIX-1'],
      deps,
    );
    expect(opened.exitCode).toBe(0);
    expect(mails.length).toBe(3);
    expect(mails.every((m) => m.kind === 'alert' && m.body.includes('[긴급 P0]'))).toBe(true);
    expect(notifications.length).toBe(1);

    // Second concurrent open fails closed
    const dup = runIncidentCli(['open', '--summary', 'another incident'], deps);
    expect(dup.exitCode).toBe(1);
    expect(dup.output).toContain('already active');

    // Unauthorized opener fails closed on fresh state
    const unauthRoot = mkdtempSync(join(tmpdir(), 'incident-unauth-'));
    dirs.push(unauthRoot);
    const unauth = runIncidentCli(['open', '--by', 'HAND-99', '--summary', 'unauthorized'], { ...deps, stateRoot: unauthRoot });
    expect(unauth.exitCode).toBe(1);
    expect(unauth.output).toContain('not authorized');

    // Land & rail are frozen for normal work, allowed only for emergency repair cell override
    expect(checkIncidentFreeze(stateRoot, 'land').frozen).toBe(true);
    expect(checkIncidentFreeze(stateRoot, 'rail').frozen).toBe(true);
    expect(checkIncidentFreeze(stateRoot, 'land', { emergencyRepairCell: 'OTHER-CELL' }).frozen).toBe(true);
    expect(checkIncidentFreeze(stateRoot, 'land', { emergencyRepairCell: 'HOTFIX-1' })).toMatchObject({
      frozen: false,
      emergencyOverride: true,
    });

    // Assign extra emergency cell as commander
    const assigned = runIncidentCli(['assign', '--by', 'TC', '--cell', 'HOTFIX-2'], deps);
    expect(assigned.exitCode).toBe(0);
    expect(checkIncidentFreeze(stateRoot, 'land', { emergencyRepairCell: 'HOTFIX-2' }).frozen).toBe(false);

    // Info mail is batched; alert/P0/crown-directive remain unfolded
    expect(shouldBatchInfoMailDuringIncident(stateRoot, policy, { kind: 'info' })).toBe(true);
    expect(shouldBatchInfoMailDuringIncident(stateRoot, policy, { kind: 'report' })).toBe(true);
    expect(shouldBatchInfoMailDuringIncident(stateRoot, policy, { kind: 'alert' })).toBe(false);
    expect(shouldBatchInfoMailDuringIncident(stateRoot, policy, { kind: 'info', priority: 2 })).toBe(false);
    expect(shouldBatchInfoMailDuringIncident(stateRoot, policy, { kind: 'info', crownDirective: 'CD-1' })).toBe(false);

    // 10-minute cadence check: not due at +9m, due at +10m
    clockMs += 9 * 60_000;
    expect(checkIncidentReportDue(stateRoot, new Date(clockMs)).overdue).toBe(false);
    clockMs += 1 * 60_000;
    expect(checkIncidentReportDue(stateRoot, new Date(clockMs)).overdue).toBe(true);

    // Commander emits report -> resets 10m clock
    const rep = runIncidentCli(
      ['report', '--by', 'TC', '--status', 'hotfix running pregate', '--next', 'land HOTFIX-1', '--eta', '15m'],
      deps,
    );
    expect(rep.exitCode).toBe(0);
    expect(rep.output).toContain('[긴급보고 #1 · incident-0800]');
    expect(checkIncidentReportDue(stateRoot, new Date(clockMs)).overdue).toBe(false);

    // Close incident -> unfreezes land/rail, emits [해제] alerts, writes retro markdown
    clockMs += 5 * 60_000;
    const closed = runIncidentCli(
      ['close', '--by', 'TC', '--root-cause', 'corrupt cache lock', '--root-cause-cell', 'CACHE-LOCK-FIX'],
      deps,
    );
    expect(closed.exitCode).toBe(0);
    expect(checkIncidentFreeze(stateRoot, 'land').frozen).toBe(false);
    expect(checkIncidentFreeze(stateRoot, 'rail').frozen).toBe(false);
    expect(shouldBatchInfoMailDuringIncident(stateRoot, policy, { kind: 'info' })).toBe(false);
    expect(mails.length).toBe(6);
    expect(mails.slice(3).every((m) => m.body.includes('[해제]'))).toBe(true);

    const retroPath = join(stateRoot, 'incident-mode', 'retro', 'incident-0800.md');
    expect(existsSync(retroPath)).toBe(true);
    const retro = readFileSync(retroPath, 'utf8');
    expect(retro).toContain('corrupt cache lock');
    expect(retro).toContain('CACHE-LOCK-FIX');
    expect(retro).toContain('hotfix running pregate');

    const statusAfter = runIncidentCli(['status'], deps);
    expect(statusAfter.output).toContain('INCIDENT CLOSED');
  });
});
