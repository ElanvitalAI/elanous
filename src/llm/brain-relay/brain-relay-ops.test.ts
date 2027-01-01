// HQ-ACP-RELAY ops slice — resident agent (install) · usage fold · onboarding relay lease (best effort, in the spot sim).
import { pinnedBuildPath, readPinnedBuild, relayBuild, residentOps } from './resident';
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BRAIN_RELAY_LABEL, installRelayAgent, plistStateDir, relayAgentResident, relayAgentSpec, relayBaseline, renderRelayAgentPlist, uninstallRelayAgent } from './install';
import { relayUsageLines, summarizeRelayAudit } from './usage';
import type { RelayAuditRow } from './server';
import { makeHqRelayProvider } from './client';
import { cleanupRelayFixture, freePort, makePack, writeChildScript, spawnRelay, runSwapInChild, makeEnv, readStreamText, TOKEN } from './relay-overlap-fixture';
import { writeCurrentGen } from './resident';

const HOME = mkdtempSync(join(tmpdir(), 'relay-home-'));   // an install locks under its home
afterAll(() => rmSync(HOME, { recursive: true, force: true }));

describe('resident relay agent', () => {
  test('outdated build alerts once at the configured 30 minute boundary', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-alert-'));
    try {
      let now = 1_000_000;
      const alerts: string[] = [];
      const ops = residentOps(dir, { now: () => now, installed: { version: 'new', buildId: 'new' },
        probe: () => ({ version: 'old', buildId: 'old', pid: 1, busy: true, startedAt: new Date(0).toISOString() }),
        breach: detail => alerts.push(detail) });
      expect(ops.check().resident).toBe(false);
      now += 1_799_999; ops.check(); expect(alerts).toHaveLength(0);
      now++; ops.check(); expect(alerts).toHaveLength(1);
      ops.check(); expect(alerts).toHaveLength(1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('busy old turn finishes while a new turn uses the replacement', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-take-'));
    try {
      const pack = join(dir, 'pack'); makePack(pack, 4);
      const script = writeChildScript(dir), port = await freePort(), env = makeEnv(dir, pack);
      writeCurrentGen(join(dir, 'brain-relay'), 1);
      const old = await spawnRelay(env, script, { port, gen: 1 });
      const provider = (capsule: string) => makeHqRelayProvider('claude', { url: () => `http://127.0.0.1:${port}`, token: () => TOKEN,
        capsuleBase: () => capsule, fallback: async () => null, mayPay: () => false, log: () => {} });
      let ended = false;
      const answer = readStreamText(provider('old'), [{ role: 'user', content: 'STREAM:4000' }], 'old').finally(() => { ended = true; });
      await Bun.sleep(150);
      const start = Date.now(), swap = await runSwapInChild(env, script, { home: dir, stateDir: dir, port });
      expect(swap.ok).toBe(true); expect(swap.gen).toBe(2);
      expect(Date.now() - start).toBeLessThan(1_800_000);
      expect(ended).toBe(false);
      expect(await readStreamText(provider('new'), [{ role: 'user', content: 'STREAM:20' }], 'new')).toBe('g2-0:g2-1:g2-2:g2-3:done');
      expect(await answer).toBe('g1-0:g1-1:g1-2:g1-3:done');
      expect(await old.proc.exited).toBe(0);
    } finally { cleanupRelayFixture(); rmSync(dir, { recursive: true, force: true }); }
  }, 20_000);
  test('a continuously busy old build requires replacement immediately', () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'relay-stale-'));
    try {
      const now = Date.parse('2026-12-23T12:00:00Z');
      const old = { version: '0.4.27', buildId: 'old-build', pid: 12, busy: true, running: 1, startedAt: new Date(now - 1000).toISOString() };
      const ops = residentOps(stateDir, { now: () => now, installed: { version: '0.4.28', buildId: 'new-build' }, probe: () => old });
      expect(ops.check().resident).toBe(false);
      expect(ops.check().detail).toContain('stale');
    } finally { rmSync(stateDir, { recursive: true, force: true }); }
  });
  test('the plist serves `brain relay serve` under the pinned state dir · resident · throttled · logs under the state', () => {
    const spec = relayAgentSpec({ home: '/Users/h', stateDir: '/Users/h/.elanous-hqstate', execPath: '/b/bun', cliPath: '/i/elanous.mjs' });
    expect(spec.programArguments).toEqual(['/b/bun', '/i/elanous.mjs', '--config-dir', '/Users/h/.elanous-hqstate', 'brain', 'relay', 'serve']);
    expect(spec.environment).toMatchObject({ ELANOUS_STATE_DIR: '/Users/h/.elanous-hqstate', ELANOUS_CONFIG_DIR: '/Users/h/.elanous-hqstate' });
    const xml = renderRelayAgentPlist(spec);
    expect(xml).toContain(`<string>${BRAIN_RELAY_LABEL}</string>`);
    expect(xml).toContain('<key>RunAtLoad</key>\n  <true/>');
    expect(xml).toContain('<key>KeepAlive</key>\n  <dict>\n    <key>SuccessfulExit</key>\n    <false/>\n  </dict>');
    expect(xml).toContain('/Users/h/.elanous-hqstate/brain-relay/serve.log');
  });
  test('install writes the plist and bootstraps it (bootout first) · not on Linux', async () => {
    const writes: string[] = []; const calls: string[][] = [];
    const stateDir = mkdtempSync(join(tmpdir(), 'relay-inst-'));
    try {
      const r = await installRelayAgent({ stateDir, home: HOME, execPath: '/b/bun', cliPath: '/i/e.mjs', firstCut: true },
        {
          platform: 'darwin',
          drainMs: 1,
          token: randomUUID(),
          probe: () => ({ ...relayBuild(), pid: 100, busy: false, startedAt: new Date().toISOString() }),
          probeHandover: () => ({ pid: 200, gen: 1, buildId: relayBuild().buildId, startedAt: new Date().toISOString(), mainListening: false, busy: false }),
          postHandover: () => ({ ok: true, url: 'http://127.0.0.1:7841', bindMs: 1 }),
          read: (path) => path.endsWith(`${BRAIN_RELAY_LABEL}.plist`) ? 'legacy plist' : null,
          write: (p) => writes.push(p),
          launchctl: (a) => { calls.push(a); return { status: 0, stderr: '' }; },
          uid: () => 501,
        });
      expect(r.ok).toBe(true);
      expect(writes).toEqual([`${HOME}/Library/LaunchAgents/${BRAIN_RELAY_LABEL}.g1.plist`]);
      expect(calls).toEqual([['bootstrap', 'gui/501', `${HOME}/Library/LaunchAgents/${BRAIN_RELAY_LABEL}.g1.plist`], ['bootout', `gui/501/${BRAIN_RELAY_LABEL}`]]);
      expect((await installRelayAgent({ stateDir: '/s' }, { platform: 'linux' })).ok).toBe(false);
    } finally { rmSync(stateDir, { recursive: true, force: true }); }
  });
});

describe('resident relay agent — failures stay retryable and visible (review must-fix)', () => {
  test('a failed bootstrap restores the previous plist (reboot still starts it) and fails · resident = loaded in launchd, not a file', async () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'relay-failed-'));
    const disk = new Map<string, string>([[`${HOME}/Library/LaunchAgents/${BRAIN_RELAY_LABEL}.g1.plist`, 'OLD-PLIST']]);
    let nowMs = 1_700_000_000_000;
    const r = await installRelayAgent({ stateDir, home: HOME, execPath: '/b/bun', cliPath: '/i/e.mjs' },
      { platform: 'darwin', token: randomUUID(), breach: () => {}, now: () => nowMs, sleep: (ms) => { nowMs += ms; }, read: (p) => disk.get(p) ?? null, write: (p, t) => disk.set(p, t), remove: (p) => disk.delete(p),
        launchctl: (a) => (a[0] === 'bootstrap' ? { status: 5, stderr: 'Bootstrap failed: 5: Input/output error' } : { status: a[0] === 'print' ? 113 : 0, stderr: '' }), uid: () => 501 });
    rmSync(stateDir, { recursive: true });
    expect(r.ok).toBe(false);
    expect(disk.get(`${HOME}/Library/LaunchAgents/${BRAIN_RELAY_LABEL}.g1.plist`)).toBe('OLD-PLIST');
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
  test('install: a failed verify cleans up the new plist and fails', async () => {
    const writes: string[] = []; const removed: string[] = [];
    let nowMs = 1_700_000_000_000;
    const r = await installRelayAgent({ stateDir: mkdtempSync(join(tmpdir(), 'relay-stuck-')), home: HOME, execPath: '/b/bun', cliPath: '/i/e.mjs', firstCut: true },
      { platform: 'darwin', token: randomUUID(), breach: () => {}, now: () => nowMs, sleep: (ms) => { nowMs += ms; }, probe: () => ({ ...relayBuild(), pid: process.pid, busy: false, startedAt: new Date().toISOString() }), probeHandover: () => null, read: () => null, write: (p) => writes.push(p), remove: (p) => removed.push(p), launchctl: () => ({ status: 0, stderr: '' }), uid: () => 501 });
    expect(r.ok).toBe(false);
    expect(writes).toEqual([`${HOME}/Library/LaunchAgents/${BRAIN_RELAY_LABEL}.g1.plist`]);
    expect(removed).toEqual([`${HOME}/Library/LaunchAgents/${BRAIN_RELAY_LABEL}.g1.plist`]);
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
    expect(u.rows).toEqual([{ backend: 'claude', turns: 3, ok: 2, errors: 1, refused: 1, toolCalls: 1, inputTokens: 10, outputTokens: 5, usageMissing: 2, capsules: 2, p50Ms: 1000, accounts: { '?': 3 } }]);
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
    const who = summarizeRelayAudit([row({ backend: 'codex', account: 'third' }), row({ backend: 'codex', account: 'third' }), row({ backend: 'codex' })], since);
    expect(relayUsageLines(who, '24h').join('\n')).toContain('accounts: codex third 2, ? 1');
    // a window with only closes still says so
    expect(relayUsageLines(summarizeRelayAudit([row({ backend: null, ref: null, outcome: 'closed', code: 'idle' })], since), '24h').join('\n')).toContain('sessions closed (idle · close): 1');
  });
});

describe('resident relay agent --previous rollback door', () => {
  const setupInstallRoot = (root: string) => {
    const installRoot = join(root, '.local', 'share', 'elanous');
    for (const [ver, commit] of [['0.4.26', 'aaaa11112222'], ['0.4.27', 'bbbb33334444']] as const) {
      const vDir = join(installRoot, 'versions', `${ver}-${commit}`, 'node_modules', 'elanous', 'bin');
      mkdirSync(vDir, { recursive: true });
      writeFileSync(join(vDir, 'elanous.mjs'), `// ${ver}\n`);
      writeFileSync(join(installRoot, 'versions', `${ver}-${commit}`, 'install.json'), JSON.stringify({ version: ver, commit }));
    }
    symlinkSync('versions/0.4.27-bbbb33334444', join(installRoot, 'current'));
    writeFileSync(join(installRoot, 'install.json'), JSON.stringify({
      version: '0.4.27',
      commit: 'bbbb33334444',
      versionDir: 'versions/0.4.27-bbbb33334444',
      previous: 'versions/0.4.26-aaaa11112222',
    }));
    return installRoot;
  };

  test('--previous switches relay to previous build without rolling back HQ, keeps baseline resident, and clears on next install', async () => {
    const home = mkdtempSync(join(tmpdir(), 'relay-prev-'));
    const stateDir = join(home, 'state');
    try {
      const installRoot = setupInstallRoot(home);
      let running = { version: '0.4.27', buildId: 'bbbb33334444', pid: 100, gen: 0 };
      const loadedGens = new Map<string, { version: string; buildId: string; pid: number; gen: number; mainListening: boolean }>();
      const ports = {
        platform: 'darwin' as const,
        uid: () => 501,
        now: () => 1_700_000_000_000,
        sleep: () => {},
        breach: () => {},
        token: randomUUID(),
        drainMs: 1,
        probe: () => (loadedGens.size > 0 ? { ...running, startedAt: '2026-12-25T00:00:00.000Z', busy: false } : null),
        probeHandover: () => {
          const latest = [...loadedGens.values()].at(-1);
          return latest
            ? { pid: latest.pid, gen: latest.gen, buildId: latest.buildId, version: latest.version, startedAt: '2026-12-25T00:00:00.000Z', mainListening: latest.mainListening, busy: false }
            : null;
        },
        postHandover: (_url: string, path: string) => {
          if (path.endsWith('/take')) {
            const latest = [...loadedGens.values()].at(-1);
            if (latest) {
              for (const g of loadedGens.values()) g.mainListening = false;
              latest.mainListening = true;
              running = { ...latest };
            }
          }
          return { ok: true, url: 'http://127.0.0.1:7841', bindMs: 1 };
        },
        launchctl: (a: string[]) => {
          if (a[0] === 'bootout') {
            const lbl = a[1]!.split('/').at(-1)!;
            loadedGens.delete(lbl);
            return { status: 0, stderr: '' };
          }
          if (a[0] === 'bootstrap') {
            const xml = readFileSync(a[2]!, 'utf8');
            const labelMatch = /<key>Label<\/key>\s*<string>([^<]+)<\/string>/.exec(xml);
            const lbl = labelMatch ? labelMatch[1]! : BRAIN_RELAY_LABEL;
            const genMatch = /\.g(\d+)$/.exec(lbl);
            const gen = genMatch ? Number(genMatch[1]) : 0;
            const next = xml.includes('0.4.26-aaaa11112222')
              ? { version: '0.4.26', buildId: 'aaaa11112222', pid: running.pid + 1, gen, mainListening: false }
              : { version: '0.4.27', buildId: 'bbbb33334444', pid: running.pid + 1, gen, mainListening: false };
            loadedGens.set(lbl, next);
            return { status: 0, stderr: '' };
          }
          if (a[0] === 'print') {
            const lbl = a[1]!.split('/').at(-1)!;
            const entry = loadedGens.get(lbl);
            return entry
              ? { status: 0, stderr: '', stdout: `gui/501/${lbl} = {\n\tstate = running\n\tpid = ${entry.pid}\n\tenvironment = {\n\t\tELANOUS_STATE_DIR => ${stateDir}\n\t}\n}` }
              : { status: 113, stderr: 'Could not find service' };
          }
          return { status: 0, stderr: '' };
        },
      };

      const prev = await installRelayAgent({ stateDir, home, installRoot, previous: true, execPath: '/b/bun' }, ports);
      expect(prev.ok).toBe(true);
      expect(readFileSync(prev.plistPath!, 'utf8')).toContain('versions/0.4.26-aaaa11112222/node_modules/elanous/bin/elanous.mjs');
      expect(readPinnedBuild(stateDir)).toMatchObject({
        kind: 'pinned',
        pin: { versionDir: 'versions/0.4.26-aaaa11112222', version: '0.4.26', buildId: 'aaaa11112222' },
      });
      expect(relayBaseline(ports, home, stateDir, installRoot).resident).toBe(true);

      // Corrupt pinned.json is never treated as healthy.
      writeFileSync(pinnedBuildPath(stateDir), '{bad-json');
      expect(relayBaseline(ports, home, stateDir, installRoot).resident).toBe(false);

      // Next normal install restores current build and clears pinned.json.
      const next = await installRelayAgent({ stateDir, home, installRoot, execPath: '/b/bun' }, ports);
      expect(next.ok).toBe(true);
      expect(readFileSync(next.plistPath!, 'utf8')).toContain('current/node_modules/elanous/bin/elanous.mjs');
      expect(readPinnedBuild(stateDir)).toEqual({ kind: 'none' });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('--previous fails cleanly when previous is missing, entry is missing, or bootstrap fails (no pin written)', async () => {
    const home = mkdtempSync(join(tmpdir(), 'relay-prev-edge-'));
    const stateDir = join(home, 'state');
    try {
      const installRoot = join(home, '.local', 'share', 'elanous');
      mkdirSync(installRoot, { recursive: true });
      writeFileSync(join(installRoot, 'install.json'), JSON.stringify({ version: '0.4.27', commit: 'bbbb33334444' }));
      const noPrev = await installRelayAgent({ stateDir, home, installRoot, previous: true }, { platform: 'darwin', token: randomUUID() });
      expect(noPrev.ok).toBe(false);
      expect(readPinnedBuild(stateDir)).toEqual({ kind: 'none' });

      writeFileSync(join(installRoot, 'install.json'), JSON.stringify({
        version: '0.4.27', commit: 'bbbb33334444', previous: 'versions/0.4.26-aaaa11112222',
      }));
      const missingBin = await installRelayAgent({ stateDir, home, installRoot, previous: true }, { platform: 'darwin', token: randomUUID() });
      expect(missingBin.ok).toBe(false);
      expect(readPinnedBuild(stateDir)).toEqual({ kind: 'none' });

      // Entry exists, but bootstrap fails: restores previous plist and does not write pinned.json.
      const vDir = join(installRoot, 'versions', '0.4.26-aaaa11112222', 'node_modules', 'elanous', 'bin');
      mkdirSync(vDir, { recursive: true });
      writeFileSync(join(vDir, 'elanous.mjs'), '// 0.4.26\n');
      writeFileSync(join(installRoot, 'versions', '0.4.26-aaaa11112222', 'install.json'), JSON.stringify({ version: '0.4.26', commit: 'aaaa11112222' }));
      const plistPath = join(home, 'Library', 'LaunchAgents', `${BRAIN_RELAY_LABEL}.g1.plist`);
      mkdirSync(join(home, 'Library', 'LaunchAgents'), { recursive: true });
      writeFileSync(plistPath, 'OLD-PLIST');
      let clock = 1_000_000;
      const bootFail = await installRelayAgent(
        { stateDir, home, installRoot, previous: true, execPath: '/b/bun' },
        {
          platform: 'darwin', uid: () => 501, token: randomUUID(), now: () => clock, sleep: ms => { clock += ms; }, breach: () => {},
          launchctl: (a) => (a[0] === 'bootstrap' ? { status: 5, stderr: 'Bootstrap failed: 5: Input/output error' } : { status: a[0] === 'print' ? 113 : 0, stderr: '' }),
        },
      );
      expect(bootFail.ok).toBe(false);
      expect(readFileSync(plistPath, 'utf8')).toBe('OLD-PLIST');
      expect(readPinnedBuild(stateDir)).toEqual({ kind: 'none' });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
