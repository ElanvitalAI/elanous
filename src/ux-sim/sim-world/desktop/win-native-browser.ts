import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startBrowserBridge, type StartedBridge } from '../../../../apps/desktop/src/browser-bridge.js';
import policyPack from '../../../../graphs/policies/desktop-browser-policy.js';
import {
  BROWSER_BRIDGE_PROBE_CLEANUP_ROW,
  BROWSER_BRIDGE_PROBE_ROWS,
  runBrowserBridgeProbe,
} from '../../../../scripts/win/browser-bridge-probe.js';
import { doctorWinNativeCaps } from '../../../cli/doctor-win-native-caps.js';
import { winNativeCaps } from '../../../platform/win-native-caps.js';
import {
  DESKTOP_BROWSER_RUNTIMES,
  desktopBrowserBridgePresent,
  isDesktopBridgePidAlive,
  setDesktopBrowserDeps,
} from '../../../tool-runtime/desktop-browser-runtimes.js';
import type { SimWorldScenario } from '../types.js';

const WIN_HOME = 'C:\\Users\\홍길동';
const WIN_DISCOVERY_DIR = 'C:\\Users\\홍길동\\.elanous\\desktop';
const EXPECTED_NOT_RUNNING = 'The Elanous desktop app is not running (or its browser bridge is not up). Ask the person to open the Elanous desktop app, then retry.';
const DEAD_EINVAL_PID = 444444; // not-policy: synthetic dead Windows PID for win32 EINVAL seam
const DEAD_ESRCH_PID = 555555; // not-policy: synthetic dead PID for ESRCH seam
const ELANGRAM_RECEIPT_PATH = fileURLToPath(
  new URL('../../../../test/fixtures/win-native/browser-bridge-probe.elangram.txt', import.meta.url),
);

function bridgePolicy(): { bridgeFile: string; maxBodyBytes: number } {
  const pack = policyPack as { agent?: { bridge_file?: unknown; max_body_bytes?: unknown } };
  assert.equal(typeof pack.agent?.bridge_file, 'string');
  assert.equal(typeof pack.agent?.max_body_bytes, 'number');
  return {
    bridgeFile: pack.agent!.bridge_file as string,
    maxBodyBytes: pack.agent!.max_body_bytes as number,
  };
}

function runtimeOf(name: string) {
  const found = DESKTOP_BROWSER_RUNTIMES.find((entry) => entry.id === name);
  assert.ok(found, `missing runtime ${name}`);
  return found;
}

function makeWinSeam(localHome: string, extraDeadPids?: ReadonlyMap<number, string>) {
  const observedDirs: string[] = [];
  const observedFiles: string[] = [];
  const mount = (winPath: string): string => {
    const prefix = `${WIN_HOME}\\`;
    assert.ok(winPath.startsWith(prefix), `expected Windows path under ${WIN_HOME}, got ${winPath}`);
    assert.equal(winPath.includes('/'), false, `expected backslash-only Windows path, got ${winPath}`);
    return join(localHome, ...winPath.slice(prefix.length).split('\\'));
  };
  setDesktopBrowserDeps({
    platform: 'win32',
    env: { NODE_ENV: 'test', USERPROFILE: WIN_HOME, HOME: '/c/Users/ignored' },
    isPidAlive: (pid) => isDesktopBridgePidAlive(pid, (target) => {
      const fakeCode = extraDeadPids?.get(target);
      if (fakeCode) throw Object.assign(new Error(`kill ${fakeCode}`), { code: fakeCode });
      process.kill(target, 0);
    }),
    readDir: (dir) => {
      observedDirs.push(dir);
      return readdirSync(mount(dir));
    },
    readText: (filePath) => {
      observedFiles.push(filePath);
      return readFileSync(mount(filePath), 'utf8');
    },
  });
  return { observedDirs, observedFiles };
}

function assertNoTokenLeak(payload: unknown, tokens: readonly string[]): void {
  const text = JSON.stringify(payload);
  for (const token of tokens) {
    assert.ok(token.length > 0);
    assert.equal(text.includes(token), false, 'bridge token leaked into output');
  }
}

// 0.4.20 네이티브로 범위 안 needs-wsl 0건 — 새 needs-wsl 행은 이 단언을 깨뜨려야 한다.
const REMAINING_NEEDS_WSL = [] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-NATIVE-BROWSER',
    title: 'Real desktop browser bridge pairs with daemon tools on a Korean win32 seam and unlocks the browser capability row',
    async run(ctx) {
      const policy = bridgePolicy();
      const workRoot = mkdtempSync(join(ctx.universeRoot || tmpdir(), 'win-native-browser-'));
      const localHome = join(workRoot, 'Users', '홍길동');
      const bridges: StartedBridge[] = [];
      const tokens: string[] = [];
      try {
        mkdirSync(localHome, { recursive: true });
        const bridge = await startBrowserBridge({
          home: localHome,
          file: policy.bridgeFile,
          maxBodyBytes: policy.maxBodyBytes,
          handler: async (action) => {
            if (action === 'state') {
              return { open: true, agentTab: true, url: 'https://example.test/native', title: 'Native Browser' };
            }
            if (action === 'snapshot') {
              return { snapshot: 'heading "Native Browser"\n  button "Continue"', truncated: false, url: 'https://example.test/native', title: 'Native Browser' };
            }
            throw new Error(`unexpected action ${action}`);
          },
        });
        bridges.push(bridge);
        tokens.push(bridge.discovery.token);

        const seam = makeWinSeam(localHome);
        assert.equal(desktopBrowserBridgePresent(), true);
        assert.equal(seam.observedDirs[0], WIN_DISCOVERY_DIR);
        assert.equal(seam.observedFiles.length, 1);
        assert.ok(seam.observedFiles[0]!.startsWith(`${WIN_DISCOVERY_DIR}\\browser-bridge-`));

        const state = await runtimeOf('desktop_browser_state').run({}, { surface: 'mcp' }) as Record<string, unknown>;
        assert.equal(state.ok, true);
        assert.equal(state.output, 'browser pane open · https://example.test/native «Native Browser»');
        assertNoTokenLeak(state, tokens);

        const snapshot = await runtimeOf('desktop_browser_snapshot').run({}, { surface: 'mcp' }) as Record<string, unknown>;
        assert.equal(snapshot.ok, true);
        assert.equal(JSON.parse(String(snapshot.output)).data.snapshot, 'heading "Native Browser"\n  button "Continue"');
        assert.equal(snapshot.trust, 'untrusted');
        assertNoTokenLeak(snapshot, tokens);

        bridge.stop();
        bridges.splice(0);
        setDesktopBrowserDeps(null);

        const expectedProbeLines = [
          ...BROWSER_BRIDGE_PROBE_ROWS.map((spec) => `PASS ${spec.row} (${spec.passReason})`),
          `SUMMARY PASS ${BROWSER_BRIDGE_PROBE_ROWS.length}/${BROWSER_BRIDGE_PROBE_ROWS.length} FAIL 0`,
        ];
        const elangramReceiptLines = readFileSync(ELANGRAM_RECEIPT_PATH, 'utf8').trimEnd().split(/\r?\n/);
        assert.deepEqual(expectedProbeLines, elangramReceiptLines);

        const probe = await runBrowserBridgeProbe({ tempBaseDir: workRoot });
        assert.deepEqual(probe.lines, expectedProbeLines);

        const caps = winNativeCaps();
        const browserCap = caps.find((row) => row.id === 'browser');
        assert.ok(browserCap);
        assert.equal(browserCap.status, 'ok');
        assert.equal(browserCap.scene, 'WIN-NATIVE-BROWSER');
        assert.equal(browserCap.unlock, '0.4.20');
        assert.ok(browserCap.evidence.endsWith(' · #46738'), `expected #46738 in browser evidence, got ${browserCap.evidence}`);

        const report = doctorWinNativeCaps({
          platform: 'win32',
          env: { NODE_ENV: 'test', ELANOUS_WINDOWS_LIMITED_REASONS: 'policy', ELANOUS_LANG: 'en' },
        });
        assert.ok(report?.rows);
        assert.deepEqual(caps.filter((row) => row.status === 'needs-wsl').map((row) => row.id), [...REMAINING_NEEDS_WSL]);
        assert.deepEqual(
          report.rows.filter((row) => row.status === 'needs-wsl').map((row) => row.id),
          [...REMAINING_NEEDS_WSL],
        );
        assert.equal(report.line, '0 capabilities need WSL. Turn on WSL for every feature.');

        ctx.recorder.event('win-native-browser.roundtrip', {
          discoveryDir: seam.observedDirs[0],
          stateOutput: state.output,
          snapshotOutput: snapshot.output,
          probeSummary: probe.lines.at(-1),
          browserStatus: browserCap.status,
        });
        return { ok: true };
      } finally {
        setDesktopBrowserDeps(null);
        for (const b of bridges.splice(0)) b.stop();
        rmSync(workRoot, { recursive: true, force: true });
      }
    },
  },
  {
    id: 'WIN-NATIVE-BROWSER-EDGES',
    title: 'Wrong token, dead PIDs, multiple instances, missing discovery, and post-stop cleanup behave strictly without leaking secrets',
    async run(ctx) {
      const policy = bridgePolicy();
      const workRoot = mkdtempSync(join(ctx.universeRoot || tmpdir(), 'win-native-browser-edges-'));
      const localHome = join(workRoot, 'Users', '홍길동');
      const localDesktopDir = join(localHome, '.elanous', 'desktop');
      const bridges: StartedBridge[] = [];
      const secrets: string[] = [];
      try {
        mkdirSync(localDesktopDir, { recursive: true });
        const deadPids = new Map<number, string>([
          [DEAD_EINVAL_PID, 'EINVAL'],
          [DEAD_ESRCH_PID, 'ESRCH'],
        ]);
        makeWinSeam(localHome, deadPids);

        // 1. Zero discovery files → existing guidance.
        const emptyRes = await runtimeOf('desktop_browser_state').run({}, { surface: 'mcp' }) as Record<string, unknown>;
        assert.equal(emptyRes.ok, false);
        assert.equal(emptyRes.code, 'desktop-not-running');
        assert.equal(emptyRes.output, EXPECTED_NOT_RUNNING);

        // 2. Start live bridge #1 + write stale dead-PID discovery files (EINVAL and ESRCH) → dead files ignored.
        const first = await startBrowserBridge({
          home: localHome,
          file: policy.bridgeFile,
          maxBodyBytes: policy.maxBodyBytes,
          handler: async () => ({ open: true, agentTab: true, url: 'https://example.test/one', title: 'Bridge One' }),
        });
        bridges.push(first);
        secrets.push(first.discovery.token);

        const deadTokenA = randomBytes(16).toString('hex');
        const deadTokenB = randomBytes(16).toString('hex');
        secrets.push(deadTokenA, deadTokenB);
        const deadFileA = join(localDesktopDir, `browser-bridge-${DEAD_EINVAL_PID}-einval.json`);
        const deadFileB = join(localDesktopDir, `browser-bridge-${DEAD_ESRCH_PID}-esrch.json`);
        writeFileSync(deadFileA, JSON.stringify({ port: first.discovery.port, token: deadTokenA, pid: DEAD_EINVAL_PID }));
        writeFileSync(deadFileB, JSON.stringify({ port: first.discovery.port, token: deadTokenB, pid: DEAD_ESRCH_PID }));

        const withDead = await runtimeOf('desktop_browser_state').run({}, { surface: 'mcp' }) as Record<string, unknown>;
        assert.equal(withDead.ok, true);
        assert.equal(withDead.output, 'browser pane open · https://example.test/one «Bridge One»');
        assertNoTokenLeak(withDead, secrets);
        rmSync(deadFileA, { force: true });
        rmSync(deadFileB, { force: true });

        // 3. Wrong bearer token pointing at live bridge #1 → 401 unauthorized, zero secret leak.
        const firstFile = readdirSync(localDesktopDir).sort()[0]!;
        const wrongToken = randomBytes(24).toString('hex');
        secrets.push(wrongToken);
        const wrongHome = join(workRoot, 'Users', 'wrong-token');
        const wrongDesktopDir = join(wrongHome, '.elanous', 'desktop');
        mkdirSync(wrongDesktopDir, { recursive: true });
        writeFileSync(
          join(wrongDesktopDir, `browser-bridge-${process.pid}-wrong.json`),
          JSON.stringify({ port: first.discovery.port, token: wrongToken, pid: process.pid }),
        );
        makeWinSeam(wrongHome, deadPids);
        const wrongAuth = await runtimeOf('desktop_browser_state').run({}, { surface: 'mcp' }) as Record<string, unknown>;
        assert.equal(wrongAuth.ok, false);
        assert.equal(wrongAuth.code, 'unauthorized');
        assert.equal(wrongAuth.output, 'desktop_browser_state failed (unauthorized): bad or missing token');
        assertNoTokenLeak(wrongAuth, secrets);

        // 4. Two live instances → instance argument required; explicit instance routes cleanly.
        makeWinSeam(localHome, deadPids);
        const second = await startBrowserBridge({
          home: localHome,
          file: policy.bridgeFile,
          maxBodyBytes: policy.maxBodyBytes,
          handler: async () => ({ open: true, agentTab: true, url: 'https://example.test/two', title: 'Bridge Two' }),
        });
        bridges.push(second);
        secrets.push(second.discovery.token);

        const files = readdirSync(localDesktopDir).sort();
        assert.equal(files.length, 2);
        const secondFile = files.find((f) => f !== firstFile)!;

        const ambiguous = await runtimeOf('desktop_browser_state').run({}, { surface: 'mcp' }) as Record<string, unknown>;
        assert.equal(ambiguous.ok, false);
        assert.equal(ambiguous.code, 'desktop-ambiguous');
        assert.deepEqual(ambiguous.instances, files);
        assert.equal(
          ambiguous.output,
          `Select a desktop instance using the instance argument. Available: ${files.join(', ')}.`,
        );
        assertNoTokenLeak(ambiguous, secrets);

        const targeted = await runtimeOf('desktop_browser_state').run({ instance: secondFile }, { surface: 'mcp' }) as Record<string, unknown>;
        assert.equal(targeted.ok, true);
        assert.equal(targeted.output, 'browser pane open · https://example.test/two «Bridge Two»');
        assertNoTokenLeak(targeted, secrets);

        // 5. Stopping both apps removes both discovery files and restores desktop-not-running.
        first.stop();
        second.stop();
        bridges.splice(0);
        assert.equal(existsSync(join(localDesktopDir, firstFile)), false);
        assert.equal(existsSync(join(localDesktopDir, secondFile)), false);
        assert.deepEqual(readdirSync(localDesktopDir), []);

        const afterStop = await runtimeOf('desktop_browser_state').run({}, { surface: 'mcp' }) as Record<string, unknown>;
        assert.equal(afterStop.ok, false);
        assert.equal(afterStop.code, 'desktop-not-running');
        assert.equal(afterStop.output, EXPECTED_NOT_RUNNING);
        assertNoTokenLeak(afterStop, secrets);

        // 6. kill(pid, 0) error-code table: only ESRCH/EINVAL mean dead; EPERM/EACCES/EIO/unknown/no-code keep candidate.
        const killCases: ReadonlyArray<{ label: string; err: unknown; expected: boolean }> = [
          { label: 'ESRCH', err: Object.assign(new Error('ESRCH'), { code: 'ESRCH' }), expected: false },
          { label: 'EINVAL', err: Object.assign(new Error('EINVAL'), { code: 'EINVAL' }), expected: false },
          { label: 'EPERM', err: Object.assign(new Error('EPERM'), { code: 'EPERM' }), expected: true },
          { label: 'EACCES', err: Object.assign(new Error('EACCES'), { code: 'EACCES' }), expected: true },
          { label: 'EIO', err: Object.assign(new Error('EIO'), { code: 'EIO' }), expected: true },
          { label: 'EUNKNOWN', err: Object.assign(new Error('EUNKNOWN'), { code: 'EUNKNOWN' }), expected: true },
          { label: 'no-code', err: new Error('no errno code'), expected: true },
        ];
        for (const item of killCases) {
          assert.equal(
            isDesktopBridgePidAlive(process.pid, () => { throw item.err; }),
            item.expected,
            `unexpected isDesktopBridgePidAlive result for ${item.label}`,
          );
        }

        const eaccesBridge = await startBrowserBridge({
          home: localHome,
          file: policy.bridgeFile,
          maxBodyBytes: policy.maxBodyBytes,
          handler: async () => ({ open: true, agentTab: true, url: 'https://example.test/eacces', title: 'EACCES Kept' }),
        });
        bridges.push(eaccesBridge);
        secrets.push(eaccesBridge.discovery.token);
        makeWinSeam(localHome, new Map([[process.pid, 'EACCES']]));
        assert.equal(desktopBrowserBridgePresent(), true);
        const eaccesState = await runtimeOf('desktop_browser_state').run({}, { surface: 'mcp' }) as Record<string, unknown>;
        assert.equal(eaccesState.ok, true);
        assert.equal(eaccesState.output, 'browser pane open · https://example.test/eacces «EACCES Kept»');
        assertNoTokenLeak(eaccesState, secrets);
        eaccesBridge.stop();
        bridges.splice(0);
        setDesktopBrowserDeps(null);

        // 7. Probe startup throw seam → all 6 rows FAIL + SUMMARY PASS 0/6 FAIL 6, zero token or message leak.
        const startThrowToken = `tok-start-${randomBytes(12).toString('hex')}`;
        secrets.push(startThrowToken);
        const startThrow = await runBrowserBridgeProbe({
          tempBaseDir: workRoot,
          startBridge: async () => {
            throw Object.assign(
              new Error(`bridge listen refused bearer=${startThrowToken} C:\\Users\\홍길동`),
              { code: 'EADDRINUSE' },
            );
          },
        });
        assert.deepEqual(
          startThrow.rows,
          BROWSER_BRIDGE_PROBE_ROWS.map((spec, index) => ({
            row: spec.row,
            status: 'FAIL' as const,
            reason: index === 0 ? 'threw: EADDRINUSE' : 'not reached',
          })),
        );
        assert.equal(startThrow.passed, 0);
        assert.equal(startThrow.failed, BROWSER_BRIDGE_PROBE_ROWS.length);
        assert.equal(startThrow.lines.at(-1), `SUMMARY PASS 0/${BROWSER_BRIDGE_PROBE_ROWS.length} FAIL ${BROWSER_BRIDGE_PROBE_ROWS.length}`);
        assertNoTokenLeak(startThrow, secrets);
        assert.equal(startThrow.lines.join('\n').includes('bridge listen refused'), false);

        const noCodeToken = `tok-nocode-${randomBytes(12).toString('hex')}`;
        secrets.push(noCodeToken);
        const startNoCode = await runBrowserBridgeProbe({
          tempBaseDir: workRoot,
          startBridge: async () => {
            throw new TypeError(`unexpected startup failure ${noCodeToken}`);
          },
        });
        assert.equal(startNoCode.rows[0]?.reason, 'threw: TypeError');
        assert.equal(startNoCode.failed, BROWSER_BRIDGE_PROBE_ROWS.length);
        assert.equal(startNoCode.lines.at(-1), `SUMMARY PASS 0/${BROWSER_BRIDGE_PROBE_ROWS.length} FAIL ${BROWSER_BRIDGE_PROBE_ROWS.length}`);
        assertNoTokenLeak(startNoCode, secrets);
        assert.equal(startNoCode.lines.join('\n').includes('unexpected startup failure'), false);

        // 8. Probe mid-run (roundtrip-snapshot) throw seam → first 2 rows PASS, rest FAIL, zero token or message leak.
        let midBridgeToken = '';
        const midThrow = await runBrowserBridgeProbe({
          tempBaseDir: workRoot,
          startBridge: async (bridgeOpts) => {
            const started = await startBrowserBridge(bridgeOpts);
            midBridgeToken = started.discovery.token;
            secrets.push(midBridgeToken);
            return started;
          },
          runTool: async (name, args) => {
            if (name === 'desktop_browser_snapshot') {
              throw Object.assign(
                new Error(`snapshot boom bearer=${midBridgeToken} C:\\Users\\홍길동`),
                { code: 'ECONNRESET' },
              );
            }
            return await runtimeOf(name).run(args, { surface: 'mcp' }) as Record<string, unknown>;
          },
        });
        assert.ok(midBridgeToken.length > 0);
        assert.deepEqual(
          midThrow.rows,
          BROWSER_BRIDGE_PROBE_ROWS.map((spec, index) => {
            if (index < 2) return { row: spec.row, status: 'PASS' as const, reason: spec.passReason };
            if (index === 2) return { row: spec.row, status: 'FAIL' as const, reason: 'threw: ECONNRESET' };
            return { row: spec.row, status: 'FAIL' as const, reason: 'not reached' };
          }),
        );
        assert.equal(midThrow.passed, 2);
        assert.equal(midThrow.failed, BROWSER_BRIDGE_PROBE_ROWS.length - 2);
        assert.equal(midThrow.lines.at(-1), `SUMMARY PASS 2/${BROWSER_BRIDGE_PROBE_ROWS.length} FAIL ${BROWSER_BRIDGE_PROBE_ROWS.length - 2}`);
        assertNoTokenLeak(midThrow, secrets);
        assert.equal(midThrow.lines.join('\n').includes('snapshot boom'), false);

        // 9. Probe cleanup throw seam (rm throws EBUSY) → 6 PASS rows + FAIL cleanup (threw: EBUSY) + SUMMARY, zero path/message/token leak.
        const cleanupThrowToken = `tok-cleanup-${randomBytes(12).toString('hex')}`;
        secrets.push(cleanupThrowToken);
        const cleanupThrow = await runBrowserBridgeProbe({
          tempBaseDir: workRoot,
          rm: () => {
            throw Object.assign(
              new Error(`EBUSY: resource busy or locked, rmdir ${WIN_HOME}\\temp bearer=${cleanupThrowToken}`),
              { code: 'EBUSY' },
            );
          },
        });
        assert.deepEqual(cleanupThrow.rows, [
          ...BROWSER_BRIDGE_PROBE_ROWS.map((spec) => ({
            row: spec.row,
            status: 'PASS' as const,
            reason: spec.passReason,
          })),
          {
            row: BROWSER_BRIDGE_PROBE_CLEANUP_ROW,
            status: 'FAIL' as const,
            reason: 'threw: EBUSY',
          },
        ]);
        const cleanupExpectedTotal = BROWSER_BRIDGE_PROBE_ROWS.length + 1;
        assert.equal(cleanupThrow.passed, BROWSER_BRIDGE_PROBE_ROWS.length);
        assert.equal(cleanupThrow.failed, 1);
        assert.equal(cleanupThrow.lines.at(-2), `FAIL ${BROWSER_BRIDGE_PROBE_CLEANUP_ROW} (threw: EBUSY)`);
        assert.equal(
          cleanupThrow.lines.at(-1),
          `SUMMARY PASS ${BROWSER_BRIDGE_PROBE_ROWS.length}/${cleanupExpectedTotal} FAIL 1`,
        );
        assertNoTokenLeak(cleanupThrow, secrets);
        assert.equal(cleanupThrow.lines.join('\n').includes('resource busy'), false);
        assert.equal(cleanupThrow.lines.join('\n').includes(WIN_HOME), false);

        const summary = {
          emptyCode: emptyRes.code,
          deadIgnoredOk: withDead.ok,
          wrongTokenCode: wrongAuth.code,
          ambiguousCode: ambiguous.code,
          targetedOk: targeted.ok,
          remainingFiles: readdirSync(localDesktopDir).length,
          afterStopCode: afterStop.code,
          eaccesKeptOk: eaccesState.ok,
          probeStartThrowSummary: startThrow.lines.at(-1),
          probeMidThrowSummary: midThrow.lines.at(-1),
          probeCleanupThrowSummary: cleanupThrow.lines.at(-1),
        };
        assertNoTokenLeak(summary, secrets);
        ctx.recorder.event('win-native-browser.edges', summary);
        return { ok: true };
      } finally {
        setDesktopBrowserDeps(null);
        for (const b of bridges.splice(0)) b.stop();
        rmSync(workRoot, { recursive: true, force: true });
      }
    },
  },
];
