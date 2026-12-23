// HQ-ACP-RELAY ops slice — resident agent (install) · usage fold · onboarding relay lease (best effort, in the spot sim).
import { relayBuild } from './resident';
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BRAIN_RELAY_LABEL, installRelayAgent, plistStateDir, relayAgentResident, relayAgentSpec, renderRelayAgentPlist, uninstallRelayAgent } from './install';
import { relayUsageLines, summarizeRelayAudit } from './usage';
import type { RelayAuditRow } from './server';

const HOME = mkdtempSync(join(tmpdir(), 'relay-home-'));   // an install locks under its home
afterAll(() => rmSync(HOME, { recursive: true, force: true }));

describe('resident relay agent', () => {
  test('the plist serves `brain relay serve` under the pinned state dir · resident · throttled · logs under the state', () => {
    const spec = relayAgentSpec({ home: '/Users/h', stateDir: '/Users/h/.elanous-hqstate', execPath: '/b/bun', cliPath: '/i/elanous.mjs' });
    expect(spec.programArguments).toEqual(['/b/bun', '/i/elanous.mjs', '--config-dir', '/Users/h/.elanous-hqstate', 'brain', 'relay', 'serve']);
    expect(spec.environment).toMatchObject({ ELANOUS_STATE_DIR: '/Users/h/.elanous-hqstate', ELANOUS_CONFIG_DIR: '/Users/h/.elanous-hqstate' });
    const xml = renderRelayAgentPlist(spec);
    expect(xml).toContain(`<string>${BRAIN_RELAY_LABEL}</string>`);
    expect(xml).toContain('<key>RunAtLoad</key>\n  <true/>');
    expect(xml).toContain('<key>KeepAlive</key>\n  <true/>');
    expect(xml).toContain('/Users/h/.elanous-hqstate/brain-relay/serve.log');
  });
  test('install writes the plist and bootstraps it (bootout first) · not on Linux', () => {
    const writes: string[] = []; const calls: string[][] = [];
    const r = installRelayAgent({ stateDir: '/tmp/x-relay-state', home: HOME, execPath: '/b/bun', cliPath: '/i/e.mjs' },
      { platform: 'darwin', probe: () => ({ ...relayBuild(), pid: calls.length, busy: false, startedAt: new Date().toISOString() }), read: () => null, write: (p) => writes.push(p), launchctl: (a) => { calls.push(a); return { status: 0, stderr: '' }; }, uid: () => 501 });
    expect(r.ok).toBe(true);
    expect(writes).toEqual([`${HOME}/Library/LaunchAgents/${BRAIN_RELAY_LABEL}.plist`]);
    expect(calls).toEqual([['bootout', `gui/501/${BRAIN_RELAY_LABEL}`], ['bootstrap', 'gui/501', `${HOME}/Library/LaunchAgents/${BRAIN_RELAY_LABEL}.plist`]]);
    expect(installRelayAgent({ stateDir: '/s' }, { platform: 'linux' }).ok).toBe(false);
  });
});

describe('resident relay agent — failures stay retryable and visible (review must-fix)', () => {
  test('a failed bootstrap restores the previous plist (reboot still starts it) and fails · resident = loaded in launchd, not a file', () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'relay-failed-'));
    const disk = new Map<string, string>([[`${HOME}/Library/LaunchAgents/${BRAIN_RELAY_LABEL}.plist`, 'OLD-PLIST']]);
    let clock = 1_000_000;
    const r = installRelayAgent({ stateDir, home: HOME, execPath: '/b/bun', cliPath: '/i/e.mjs' },
      { platform: 'darwin', breach: () => {}, now: () => clock, sleep: ms => { clock += ms; }, read: (p) => disk.get(p) ?? null, write: (p, t) => disk.set(p, t), remove: (p) => disk.delete(p),
        launchctl: (a) => (a[0] === 'bootstrap' ? { status: 5, stderr: 'Bootstrap failed: 5: Input/output error' } : { status: 0, stderr: '' }), uid: () => 501 });
    rmSync(stateDir, { recursive: true });
    expect(r.ok).toBe(false);
    expect(disk.get(`${HOME}/Library/LaunchAgents/${BRAIN_RELAY_LABEL}.plist`)).toBe('OLD-PLIST');
    expect(relayAgentResident({ platform: 'darwin', uid: () => 501, read: () => 'P', launchctl: () => ({ status: 113, stderr: 'Could not find service' }) }).resident).toBe(false);
    expect(relayAgentResident({ platform: 'darwin', uid: () => 501, read: () => 'P', launchctl: () => ({ status: 0, stderr: '', stdout: 'state = running' }) })).toEqual({ resident: true, detail: 'loaded · state running' });
    // loaded but its plist is gone → not resident (a reboot would not start it) → the baseline reinstalls
    expect(relayAgentResident({ platform: 'darwin', uid: () => 501, read: () => null, launchctl: () => ({ status: 0, stderr: '', stdout: 'state = running' }) }).resident).toBe(false);
    // the HQ baseline asks with --hq: the LOADED job's state dir (launchctl print), not the plist on disk, decides
    const printOf = (stateDir: string | null) => ({ status: 0, stderr: '', stdout: [`gui/501/${BRAIN_RELAY_LABEL} = {`, '\tstate = running',
      '\tinherited environment = {', '\t\tELANOUS_STATE_DIR => /Users/h/.elanous-hqstate', '\t}',
      '\tenvironment = {', '\t\tHOME => /Users/h', ...(stateDir ? [`\t\tELANOUS_STATE_DIR => ${stateDir}`] : []), '\t}', '}'].join('\n') });
    const hqPlist = renderRelayAgentPlist(relayAgentSpec({ home: '/Users/h', stateDir: '/Users/h/.elanous-hqstate', execPath: '/b/bun', cliPath: '/i/e.mjs' }));
    expect(plistStateDir(hqPlist)).toBe('/Users/h/.elanous-hqstate');
    const at = (stateDir: string | null) => relayAgentResident({ platform: 'darwin', uid: () => 501, read: () => hqPlist, launchctl: () => printOf(stateDir) }, '/Users/h', '/Users/h/.elanous-hqstate/');
    // the plist on disk says HQ, but the job launchd loaded serves another state → «no» (install --hq replaces the job)
    expect(at('/Users/h/.elanous')).toMatchObject({ resident: false, detail: expect.stringContaining('loaded agent serves /Users/h/.elanous, not') });
    expect(at('/Users/h/.elanous-hqstate')).toEqual({ resident: true, detail: 'loaded · state running' });
    expect(at(null).resident).toBe(false);   // launchd shows no state dir for the job (only the inherited one) → unknown → «no»
    // the loaded job serves HQ but the plist on disk was rewritten to another state → a reboot would start the wrong relay → «no»
    const otherPlist = renderRelayAgentPlist(relayAgentSpec({ home: '/Users/h', stateDir: '/Users/h/.elanous', execPath: '/b/bun', cliPath: '/i/e.mjs' }));
    expect(relayAgentResident({ platform: 'darwin', uid: () => 501, read: () => otherPlist, launchctl: () => printOf('/Users/h/.elanous-hqstate') }, '/Users/h', '/Users/h/.elanous-hqstate'))
      .toMatchObject({ resident: false, detail: expect.stringContaining('plist on disk serves /Users/h/.elanous') });
  });
  test('install: a running relay that will not stop is left as it is (no plist written or removed)', () => {
    const writes: string[] = []; const removed: string[] = [];
    const r = installRelayAgent({ stateDir: mkdtempSync(join(tmpdir(), 'relay-stuck-')), home: HOME, execPath: '/b/bun', cliPath: '/i/e.mjs' },
      { platform: 'darwin', probe: () => ({ ...relayBuild(), pid: process.pid, busy: false, startedAt: new Date().toISOString() }), read: () => null, write: (p) => writes.push(p), remove: (p) => removed.push(p), launchctl: (a) => (a[0] === 'bootout' ? { status: 5, stderr: 'Boot-out failed: 5: Input/output error' } : { status: 0, stderr: '' }), uid: () => 501 });
    expect(r.ok).toBe(false);
    expect([writes, removed]).toEqual([[], []]);
  });
  test('uninstall: a relay that will not stop keeps its plist and fails · not loaded = removed', () => {
    const removed: string[] = [];
    // bootout fails AND launchd still has it (print rc 0) → kept · bootout fails but print says absent → removed
    const stuck = uninstallRelayAgent({ launchctl: (a) => (a[0] === 'print' ? { status: 0, stderr: '' } : { status: 5, stderr: 'Boot-out failed: 5: Input/output error' }), remove: (p) => removed.push(p), uid: () => 501 }, '/Users/h');
    expect(stuck.ok).toBe(false);
    expect(removed).toEqual([]);
    const gone = uninstallRelayAgent({ launchctl: (a) => (a[0] === 'print' ? { status: 113, stderr: 'Could not find service' } : { status: 5, stderr: 'Boot-out failed: 5: Input/output error' }), remove: (p) => removed.push(p), uid: () => 501 }, '/Users/h');
    expect(gone.ok).toBe(true);
    expect(removed.length).toBe(1);
    // bootout failed and print timed out (state unknown) → kept, failure reported
    const unknown = uninstallRelayAgent({ launchctl: (a) => (a[0] === 'print' ? { status: null, stderr: '' } : { status: 5, stderr: 'Boot-out failed: 5: Input/output error' }), remove: (p) => removed.push(p), uid: () => 501 }, '/Users/h');
    expect(unknown.ok).toBe(false);
    expect(removed.length).toBe(1);
  });
});

describe('relay usage', () => {
  const row = (o: Partial<RelayAuditRow>): RelayAuditRow => ({ event: 'brain-relay', at: '2026-12-06T05:00:00.000Z', capsule: 'c1', peer: '100.64.0.7', backend: 'claude', ref: 'claude:opus', outcome: 'ok', ms: 1000, ...o });
  test.each(['missing', 'outside the window'] as const)('usage reports an audit %s and the general usage section stays silent', (audit) => {
    const state = mkdtempSync(join(tmpdir(), 'relay-usage-'));
    const path = join(state, 'brain-relay', 'audit.jsonl');
    try {
      if (audit === 'outside the window') {
        mkdirSync(join(state, 'brain-relay'));
        writeFileSync(path, JSON.stringify(row({ at: new Date(0).toISOString() })) + '\n');
      }
      const result = Bun.spawnSync([process.execPath, '-e', `
        import { Command } from 'commander';
        import { registerBrainRelayCommands } from './cli';
        import { liveRelayUsageLines } from './usage';
        const brain = new Command();
        registerBrainRelayCommands(brain);
        await brain.parseAsync(['relay', 'usage', '--hours', '6'], { from: 'user' });
        console.log(JSON.stringify(liveRelayUsageLines()));
      `], { cwd: import.meta.dir, env: { ...process.env, ELANOUS_STATE_DIR: state } });
      expect(result.stderr.toString()).toBe('');
      expect(result.exitCode).toBe(0);
      const line = audit === 'missing' ? `no relay audit on this host (${path})` : 'no relayed turns in the last 6h';
      expect(result.stdout.toString()).toBe(`${line}\n[]\n`);
    } finally {
      rmSync(state, { recursive: true, force: true });
    }
  });
  test('folds per backend: turns · ok/err · refused · tools · tokens · distinct capsules · p50 · door refusals · closes', () => {
    const since = Date.parse('2026-12-06T00:00:00Z');
    const u = summarizeRelayAudit([
      row({ ms: 1000, toolCalls: 1, inputTokens: 10, outputTokens: 5 }), row({ ms: 3000, capsule: 'c2' }), row({ outcome: 'error', code: 'upstream-failed', ms: 20 }),
      row({ outcome: 'refused', code: 'saturated' }), row({ backend: null, ref: null, outcome: 'refused', code: 'unauthorized', capsule: '-' }),
      row({ backend: null, ref: null, outcome: 'closed', code: 'idle' }), row({ at: '2026-12-05T00:00:00.000Z' }),
    ], since);
    expect(u.rows).toEqual([{ backend: 'claude', turns: 3, ok: 2, errors: 1, refused: 1, toolCalls: 1, inputTokens: 10, outputTokens: 5, usageMissing: 2, capsules: 2, p50Ms: 1000 }]);
    expect(u.refusals).toEqual({ saturated: 1, unauthorized: 1 });
    expect(u.closed).toBe(1);
    const lines = relayUsageLines(u, '24h');
    expect(lines[0]).toContain('HQ relay');
    expect(lines.join('\n')).toContain('refused: saturated 1 · unauthorized 1');
    // turns without reported usage are not shown as a real 0: the totals carry «+?» and the missing count is named
    expect(lines[1]).toContain('10/5+?');
    expect(lines.join('\n')).toContain('tokens unknown, totals are a lower bound): claude 2');
    // one side missing is still missing (input reported, output not → +?) · both reported → no marker
    const half = summarizeRelayAudit([row({ inputTokens: 7, outputTokens: null }), row({ inputTokens: null, outputTokens: 3 })], since);
    expect(half.rows[0]).toMatchObject({ inputTokens: 7, outputTokens: 3, usageMissing: 2 });
    const full = summarizeRelayAudit([row({ inputTokens: 7, outputTokens: 3 })], since);
    expect(full.rows[0]!.usageMissing).toBe(0);
    expect(relayUsageLines(full, '24h').join('\n')).not.toContain('+?');
    expect(relayUsageLines(summarizeRelayAudit([], since), '24h')).toEqual([]);   // no relay here → no lines under `eln usage`
    // a window with only closes still says so
    expect(relayUsageLines(summarizeRelayAudit([row({ backend: null, ref: null, outcome: 'closed', code: 'idle' })], since), '24h').join('\n')).toContain('sessions closed (idle · close): 1');
  });
});
