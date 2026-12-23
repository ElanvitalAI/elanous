// WIN-NATIVE-BROWSER — isolated Windows native probe for the desktop browser loopback bridge.
// Runs in a temporary Korean-named HOME (zero writes to real ~/.elanous, 127.0.0.1 only, fake handler, zero secret output).
// Usage on Windows (or macOS/Linux): bun scripts/win/browser-bridge-probe.ts
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startBrowserBridge, type StartedBridge } from '../../apps/desktop/src/browser-bridge.js';
import policyPack from '../../graphs/policies/desktop-browser-policy.js';
import {
  DESKTOP_BROWSER_RUNTIMES,
  desktopBrowserBridgePresent,
  setDesktopBrowserDeps,
} from '../../src/tool-runtime/desktop-browser-runtimes.js';

export interface ProbeRowSpec {
  readonly row: string;
  readonly passReason: string;
}

export const BROWSER_BRIDGE_PROBE_ROWS = [
  { row: 'discovery-korean-home', passReason: 'ok' },
  { row: 'roundtrip-state', passReason: 'ok' },
  { row: 'roundtrip-snapshot', passReason: 'ok' },
  { row: 'dead-pid-ignored', passReason: 'ok' },
  { row: 'wrong-token-refused', passReason: '401 unauthorized' },
  { row: 'stop-removes-discovery', passReason: 'removed' },
] as const satisfies readonly ProbeRowSpec[];

export type ProbeRowName = (typeof BROWSER_BRIDGE_PROBE_ROWS)[number]['row'];

export interface ProbeRowResult {
  row: string;
  status: 'PASS' | 'FAIL';
  reason: string;
}

export interface BrowserBridgeProbeReport {
  rows: ProbeRowResult[];
  lines: string[];
  passed: number;
  failed: number;
}

export const BROWSER_BRIDGE_PROBE_CLEANUP_ROW = 'cleanup';

export interface BrowserBridgeProbeOptions {
  tempBaseDir?: string;
  startBridge?: typeof startBrowserBridge;
  runTool?: (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  rm?: (path: string, options?: { recursive?: boolean; force?: boolean }) => void;
}

const PROBE_URL = 'https://example.test/win-probe';
const PROBE_TITLE = 'Windows Native Probe';
const PROBE_SNAPSHOT = 'heading "Windows Native Probe"\n  button "Open"';
const EXPECTED_STATE = `browser pane open · ${PROBE_URL} «${PROBE_TITLE}»`;
const DEAD_PID = 2147483647; // not-policy: synthetic non-existent 32-bit max PID for dead-discovery probe

function safeErrorTag(err: unknown): string {
  if (err && typeof err === 'object') {
    const code = (err as { code?: unknown }).code;
    if (typeof code === 'string' && /^[A-Za-z0-9_.-]+$/.test(code)) return code;
    const name = (err as { name?: unknown }).name;
    if (typeof name === 'string' && /^[A-Za-z0-9_.-]+$/.test(name)) return name;
  }
  return 'Error';
}

function readBridgePolicy(): { bridgeFile: string; maxBodyBytes: number } {
  const pack = policyPack as { agent?: { bridge_file?: unknown; max_body_bytes?: unknown } };
  if (typeof pack.agent?.bridge_file !== 'string' || typeof pack.agent?.max_body_bytes !== 'number') {
    throw new Error('desktop-browser policy: agent.bridge_file / agent.max_body_bytes missing');
  }
  return { bridgeFile: pack.agent.bridge_file, maxBodyBytes: pack.agent.max_body_bytes };
}

function runtimeOf(name: string) {
  const found = DESKTOP_BROWSER_RUNTIMES.find((entry) => entry.id === name);
  if (!found) throw new Error(`missing runtime ${name}`);
  return found;
}

function bindProbeHome(homeDir: string): void {
  if (process.platform === 'win32') {
    setDesktopBrowserDeps({
      platform: 'win32',
      env: { ...process.env, NODE_ENV: 'test', USERPROFILE: homeDir, HOME: homeDir },
    });
    return;
  }
  setDesktopBrowserDeps({ home: () => homeDir });
}

export async function runBrowserBridgeProbe(opts?: BrowserBridgeProbeOptions): Promise<BrowserBridgeProbeReport> {
  const startBridge = opts?.startBridge ?? startBrowserBridge;
  const runTool = opts?.runTool ?? (async (name, args) => await runtimeOf(name).run(args, { surface: 'mcp' }) as Record<string, unknown>);
  const removeRoot = opts?.rm ?? rmSync;
  const secrets: string[] = [];
  const rows: ProbeRowResult[] = [];
  let root: string | undefined;
  let probeHome = '';
  let wrongTokenHome = '';
  let desktopDir = '';
  let discoveryPath = '';
  let bridge: StartedBridge | undefined;

  const handlers: Record<ProbeRowName, () => Promise<{ ok: boolean; failReason?: string }>> = {
    'discovery-korean-home': async () => {
      const policy = readBridgePolicy();
      root = mkdtempSync(join(opts?.tempBaseDir ?? tmpdir(), 'elanous-win-browser-probe-'));
      probeHome = join(root, '홍길동');
      wrongTokenHome = join(root, 'wrong-token');
      mkdirSync(probeHome, { recursive: true });
      bridge = await startBridge({
        home: probeHome,
        file: policy.bridgeFile,
        maxBodyBytes: policy.maxBodyBytes,
        handler: async (action) => {
          if (action === 'state') {
            return { open: true, agentTab: true, url: PROBE_URL, title: PROBE_TITLE };
          }
          if (action === 'snapshot') {
            return { snapshot: PROBE_SNAPSHOT, truncated: false, url: PROBE_URL, title: PROBE_TITLE };
          }
          throw new Error(`unsupported probe action ${action}`);
        },
      });
      secrets.push(bridge.discovery.token);

      desktopDir = join(probeHome, '.elanous', 'desktop');
      const discoveryFiles = existsSync(desktopDir) ? readdirSync(desktopDir).sort() : [];
      discoveryPath = discoveryFiles[0] ? join(desktopDir, discoveryFiles[0]) : '';
      bindProbeHome(probeHome);

      const discovered = discoveryFiles.length === 1 && existsSync(discoveryPath) && desktopBrowserBridgePresent();
      return discovered ? { ok: true } : { ok: false, failReason: 'discovery file missing or unreadable' };
    },
    'roundtrip-state': async () => {
      const stateRes = await runTool('desktop_browser_state', {});
      const stateOk = stateRes.ok === true && stateRes.output === EXPECTED_STATE;
      return stateOk ? { ok: true } : { ok: false, failReason: `unexpected state (${String(stateRes.code ?? 'bad-output')})` };
    },
    'roundtrip-snapshot': async () => {
      const snapRes = await runTool('desktop_browser_snapshot', {});
      let envelope: { trust?: unknown; data?: { snapshot?: unknown; url?: unknown; title?: unknown; truncated?: unknown } } | undefined;
      try {
        if (typeof snapRes.output === 'string') envelope = JSON.parse(snapRes.output);
      } catch {
        // Invalid output is a failed probe row, not an exception or a successful snapshot.
      }
      const snapOk = snapRes.ok === true && snapRes.trust === 'untrusted'
        && envelope?.trust === 'untrusted' && envelope.data?.snapshot === PROBE_SNAPSHOT
        && envelope.data?.url === PROBE_URL && envelope.data?.title === PROBE_TITLE
        && envelope.data?.truncated === false;
      return snapOk ? { ok: true } : { ok: false, failReason: `unexpected snapshot (${String(snapRes.code ?? 'bad-output')})` };
    },
    'dead-pid-ignored': async () => {
      if (!bridge) return { ok: false, failReason: 'bridge not running' };
      const deadToken = randomBytes(16).toString('hex');
      secrets.push(deadToken);
      const deadFile = join(desktopDir, `browser-bridge-${DEAD_PID}-dead.json`);
      writeFileSync(deadFile, JSON.stringify({ port: bridge.discovery.port, token: deadToken, pid: DEAD_PID }));
      try {
        const withDeadRes = await runTool('desktop_browser_state', {});
        const deadOk = withDeadRes.ok === true && withDeadRes.output === EXPECTED_STATE;
        return deadOk ? { ok: true } : { ok: false, failReason: `dead pid interfered (${String(withDeadRes.code ?? 'bad-output')})` };
      } finally {
        rmSync(deadFile, { force: true });
      }
    },
    'wrong-token-refused': async () => {
      if (!bridge) return { ok: false, failReason: 'bridge not running' };
      const wrongToken = randomBytes(24).toString('hex');
      secrets.push(wrongToken);
      const wrongDesktopDir = join(wrongTokenHome, '.elanous', 'desktop');
      mkdirSync(wrongDesktopDir, { recursive: true });
      writeFileSync(
        join(wrongDesktopDir, `browser-bridge-${process.pid}-wrong.json`),
        JSON.stringify({ port: bridge.discovery.port, token: wrongToken, pid: process.pid }),
      );
      bindProbeHome(wrongTokenHome);
      const wrongRes = await runTool('desktop_browser_state', {});
      const wrongOk = wrongRes.ok === false && wrongRes.code === 'unauthorized';
      return wrongOk ? { ok: true } : { ok: false, failReason: `unexpected auth (${String(wrongRes.code ?? 'ok')})` };
    },
    'stop-removes-discovery': async () => {
      bindProbeHome(probeHome);
      bridge?.stop();
      bridge = undefined;
      const removed = Boolean(discoveryPath) && !existsSync(discoveryPath);
      const afterStopRes = await runTool('desktop_browser_state', {});
      const stopOk = removed && afterStopRes.ok === false && afterStopRes.code === 'desktop-not-running';
      return stopOk ? { ok: true } : { ok: false, failReason: `post-stop state invalid (removed=${String(removed)})` };
    },
  };

  let aborted = false;
  try {
    for (const spec of BROWSER_BRIDGE_PROBE_ROWS) {
      if (aborted) {
        rows.push({ row: spec.row, status: 'FAIL', reason: 'not reached' });
        continue;
      }
      try {
        const outcome = await handlers[spec.row]();
        rows.push({
          row: spec.row,
          status: outcome.ok ? 'PASS' : 'FAIL',
          reason: outcome.ok ? spec.passReason : (outcome.failReason ?? 'failed'),
        });
      } catch (err) {
        aborted = true;
        rows.push({ row: spec.row, status: 'FAIL', reason: `threw: ${safeErrorTag(err)}` });
      }
    }
  } finally {
    let cleanupErrorTag: string | undefined;
    const captureCleanupError = (err: unknown): void => {
      if (cleanupErrorTag === undefined) cleanupErrorTag = safeErrorTag(err);
    };
    try {
      bridge?.stop();
    } catch (err) {
      captureCleanupError(err);
    }
    try {
      setDesktopBrowserDeps(null);
    } catch (err) {
      captureCleanupError(err);
    }
    try {
      if (root) removeRoot(root, { recursive: true, force: true });
    } catch (err) {
      captureCleanupError(err);
    }
    if (cleanupErrorTag !== undefined) {
      rows.push({
        row: BROWSER_BRIDGE_PROBE_CLEANUP_ROW,
        status: 'FAIL',
        reason: `threw: ${cleanupErrorTag}`,
      });
    }
  }

  const passed = rows.filter((entry) => entry.status === 'PASS').length;
  const failed = rows.length - passed;
  const lines = [
    ...rows.map((entry) => `${entry.status} ${entry.row} (${entry.reason})`),
    `SUMMARY PASS ${passed}/${rows.length} FAIL ${failed}`,
  ];
  for (const secret of secrets) {
    if (secret && lines.some((line) => line.includes(secret))) {
      throw new Error('probe output leaked a secret token');
    }
  }
  return { rows, lines, passed, failed };
}

if (import.meta.main) {
  const report = await runBrowserBridgeProbe();
  for (const line of report.lines) console.log(line);
  process.exit(report.failed === 0 ? 0 : 1);
}
