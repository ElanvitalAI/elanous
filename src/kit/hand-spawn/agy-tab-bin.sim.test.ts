// AGY-TAB-BIN-RESOLVER sim/edge — an agy hand tab picks its binary with the one agy resolver (AGY-BIN-GATEKEEPER · #43184):
// body-login.yaml candidates in order, a copy whose `--version` hangs (Gatekeeper first launch · _dyld_start) skipped, never a
// fixed path in hand-spawn.yaml. The probe test runs the real host probe (bash ⊕ python3) against a fake home — no ssh.
// Expectations are independent literals (paths, refusal words) — never rebuilt from the product's own helpers.
import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { handsModelsFrom, launchScript, loadHandSpawnPolicy, parseHandSpawnPolicy, parseProbe, preflight, resolveModel, type ProbeFacts } from './index.js';
import { probeScript } from './live.js';

const policy = loadHandSpawnPolicy();
const hands = handsModelsFrom({ models: {}, claude_code: { launch: { command: 'claude', args: [], model: 'opus' } } });
const plan = resolveModel('agy', policy, hands);

function fakeHost() {
  const home = mkdtempSync(join(tmpdir(), 'agy-tab-bin-'));
  const brew = join(home, 'opt-homebrew-bin'); mkdirSync(brew, { recursive: true });
  const vendorDir = join(home, '.local', 'bin'); mkdirSync(vendorDir, { recursive: true });
  // held = the brew cask copy macOS Gatekeeper holds: the process never gets past _dyld_start, so --version never answers
  writeFileSync(join(brew, 'agy'), '#!/bin/sh\nexec sleep 30\n'); chmodSync(join(brew, 'agy'), 0o755);
  writeFileSync(join(vendorDir, 'agy'), '#!/bin/sh\nread -r unexpected && exit 1\necho "agy 1.5.25"\n'); chmodSync(join(vendorDir, 'agy'), 0o755);
  return { home, held: join(brew, 'agy'), vendor: join(vendorDir, 'agy') };
}

/** The live probe with the candidate list swapped for the fake host's (the live list points at real /opt/homebrew). */
function runProbe(home: string, candidates: string, timeoutMs = 600): ProbeFacts | null { // 출처: #43184 agy-bin-gatekeeper.test sim timeout — the fake held copy sleeps 30 s, the vendor stub answers at once
  const script = probeScript(plan, [], policy, 'claude')
    .replace(/^export HS_AGY_BINS=.*$/m, `export HS_AGY_BINS='${candidates}'`)
    .replace(/^export HS_AGY_TIMEOUT_MS=.*$/m, `export HS_AGY_TIMEOUT_MS='${timeoutMs}'`);
  const r = spawnSync('bash', ['-s'], { input: script, encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, SHELL: '/bin/sh' }, timeout: 30_000 }); // 출처: #43184 sim outer bound — the probe's own launchctl check is 10 s on a loaded host
  return parseProbe(r.stdout);
}

const facts = (agy: ProbeFacts['agy']): ProbeFacts => ({ platform: 'darwin', home: '/Users/u', cores: 18, memMb: 131072, eln: true, shellKeyEnv: [], agy });
const pre = (f: ProbeFacts) => preflight({ seat: 'HAND-AGY-1', host: 'msb1', hostDeclared: true, taken: new Set(), facts: f, plan, hands: [], accounts: [] }, policy);

describe('AGY-TAB-BIN-RESOLVER', () => {
  test('hand-spawn.yaml names no agy path — runtimes.agy.bin_from: body-login · a fixed bin literal is refused', () => {
    const raw = parse(readFileSync(join(import.meta.dir, '../../../graphs/policies/hand-spawn.yaml'), 'utf8')) as { runtimes: { agy: Record<string, unknown> } };
    expect(raw.runtimes.agy.bin).toBeUndefined();
    expect(raw.runtimes.agy.bin_from).toBe('body-login');
    expect(policy.agy.binFrom).toBe('body-login');
    const doc = parse(readFileSync(join(import.meta.dir, '../../../graphs/policies/hand-spawn.yaml'), 'utf8')) as { runtimes: { agy: Record<string, unknown> } };
    doc.runtimes.agy = { ...doc.runtimes.agy, bin: '/opt/homebrew/bin/agy' };
    expect(() => parseHandSpawnPolicy(doc)).toThrow('runtimes.agy.bin is retired');
  });

  test('the probe walks the same candidates as the ACP resolver (body-login.yaml · vendor build first)', () => {
    const s = probeScript(plan, [], policy, 'claude');
    expect(s).toContain("export HS_AGY_BINS='~/.local/bin/agy /opt/homebrew/bin/agy /usr/local/bin/agy'");
    expect(s).toContain("export HS_AGY_TIMEOUT_MS='8000'");
  });

  test('held brew copy present, vendor build first → the tab picks the vendor build (the held copy is never launched)', () => {
    const h = fakeHost();
    try {
      const f = runProbe(h.home, `~/.local/bin/agy ${h.held}`);
      expect(f?.agy?.path).toBe(h.vendor);
      expect(f?.cliVersion).toBe('agy 1.5.25');
      expect(f?.versionAfterEof).toBe(true);
      expect(f?.agy?.held).toEqual([]);
    } finally { rmSync(h.home, { recursive: true, force: true }); }
  });

  test('held copy listed before the vendor build → skipped as held (launch timeout), the vendor build picked', () => {
    const h = fakeHost();
    try {
      const t0 = Date.now();
      const f = runProbe(h.home, `${h.held} ~/.local/bin/agy`);
      expect(f?.agy?.path).toBe(h.vendor);
      expect(f?.agy?.held).toEqual([h.held]);
      expect(Date.now() - t0).toBeLessThan(20_000);
    } finally { rmSync(h.home, { recursive: true, force: true }); }
  });

  test('only a held copy → no pick · preflight refuses with the Gatekeeper reason, nothing opened', () => {
    const h = fakeHost();
    try {
      const f = runProbe(h.home, h.held);
      expect(f?.agy?.path).toBeNull();
      expect(f?.agy?.held).toEqual([h.held]);
    } finally { rmSync(h.home, { recursive: true, force: true }); }
    const v = pre(facts({ bin: false, path: null, held: ['/opt/homebrew/bin/agy'], guiSession: true }));
    expect(v.ok).toBe(false);
    expect(v.refusals.join('\n')).toContain('msb1: every agy copy there is Gatekeeper-held (/opt/homebrew/bin/agy did not answer --version)');
  });

  test('the launch line runs the binary the probe picked — never /opt/homebrew/bin/agy', () => {
    const v = pre(facts({ bin: true, path: '/Users/u/.local/bin/agy', held: ['/opt/homebrew/bin/agy'], guiSession: true }));
    expect(v.ok).toBe(true);
    expect(v.notes).toContain('agy /Users/u/.local/bin/agy (skipped Gatekeeper-held /opt/homebrew/bin/agy)');
    const launch = launchScript({ seat: 'HAND-AGY-1', host: 'msb1', dir: '/Users/u/elanous-hq/seats/HAND-AGY-1', home: '/Users/u', platform: 'darwin', plan, agyBin: '/Users/u/.local/bin/agy' }, policy);
    expect(launch).toContain('/Users/u/.local/bin/agy');
    expect(launch).not.toContain('/opt/homebrew/bin/agy');
    expect(() => launchScript({ seat: 'HAND-AGY-1', host: 'msb1', dir: '/d', home: '/Users/u', platform: 'darwin', plan }, policy)).toThrow('facts.agy.path');
  });
});
