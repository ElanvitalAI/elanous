// HQ-ACP-RELAY — `eln brain relay install|uninstall`: the relay as a resident launchd agent on HQ (KeepAlive · RunAtLoad).
// 🔗 내부 문서 `WORKER-UNIFY` §20-6. The guardian's host baseline (graphs/loop-agents/guardian/host-baseline.yaml
// `brain-relay-resident` · on: self = HQ) senses «loaded ⊕ plist ⊕ the loaded job serves the HQ state (launchctl print)» (`resident --hq`) and runs `install --hq` when not — so whichever host holds HQ ends
// up serving the relay, and a reboot brings it back. The plist pins the state dir of the process that installed it (the HQ state),
// so the relay reads the same secret store (`brain-relay`) and writes its URL where the fleet conductor reads it.
import {
  claimSwap,
  clearPinnedBuild,
  readCurrentGen,
  recordFact,
  residentOps,
  swapDir,
  swapping,
  writePinnedBuild,
  type ResidentPorts,
} from './resident.js';
import {
  BRAIN_RELAY_LABEL,
  defaultLaunchctl,
  genLabel,
  relayAgentSpec,
  renderRelayAgentPlist,
  swapRelay,
  sweepDeadGenerations,
  type InstallPorts,
  type RelayAgentSpec,
} from './swap.js';
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';

export { BRAIN_RELAY_LABEL, genLabel, relayAgentSpec, renderRelayAgentPlist, swapRelay, sweepDeadGenerations, type InstallPorts, type RelayAgentSpec };

const SAFE_VERSION_DIR = /^versions\/([A-Za-z0-9][A-Za-z0-9._-]*)$/;

function defaultCliPath(home = homedir(), installRoot?: string): string {
  const root = installRoot ?? join(home, '.local', 'share', 'elanous');
  const installed = join(root, 'current', 'node_modules', 'elanous', 'bin', 'elanous.mjs');
  return existsSync(installed) ? installed : (process.argv[1] ?? installed);
}

function readJsonRecord(path: string, read?: (path: string) => string | null): Record<string, unknown> | null {
  try {
    const raw = read ? read(path) : readFileSync(path, 'utf8');
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function readBuildFromDir(versionRoot: string, versionName: string, read?: (path: string) => string | null): { version: string; buildId: string } | null {
  const meta = readJsonRecord(join(versionRoot, 'install.json'), read);
  const version = typeof meta?.version === 'string' && meta.version.trim() ? meta.version.trim() : '';
  const commit = typeof meta?.commit === 'string' && meta.commit.trim() ? meta.commit.trim() : '';
  if (version && commit) return { version, buildId: commit };
  const parsed = /^(.+?)-(?:dev\.)?([0-9a-f]{12})(?:-dirty)?$/.exec(versionName);
  if (version || parsed) {
    return {
      version: version || parsed![1]!,
      buildId: commit || parsed?.[2] || version || versionName,
    };
  }
  return null;
}

function resolvePreviousBuild(
  installRoot: string,
  read?: (path: string) => string | null,
  overrideCliPath?: string,
): { ok: true; versionDir: string; cliPath: string; version: string; buildId: string } | { ok: false; detail: string } {
  const rootMeta = readJsonRecord(join(installRoot, 'install.json'), read);
  const previous = typeof rootMeta?.previous === 'string' ? rootMeta.previous.trim() : '';
  const match = SAFE_VERSION_DIR.exec(previous);
  if (!match || previous.includes('..')) {
    return { ok: false, detail: `brain relay install --previous: no valid previous version recorded in ${join(installRoot, 'install.json')}` };
  }
  const versionName = match[1]!;
  const versionRoot = join(installRoot, 'versions', versionName);
  const cliPath = overrideCliPath ?? join(versionRoot, 'node_modules', 'elanous', 'bin', 'elanous.mjs');
  if (!overrideCliPath && !existsSync(cliPath)) {
    return { ok: false, detail: `brain relay install --previous: missing entry at ${cliPath}` };
  }
  const build = readBuildFromDir(versionRoot, versionName, read);
  if (!build) {
    return { ok: false, detail: `brain relay install --previous: cannot determine build identity for ${previous}` };
  }
  return { ok: true, versionDir: previous, cliPath, version: build.version, buildId: build.buildId };
}

function readCurrentBuildForRoot(installRoot: string, read?: (path: string) => string | null): { version: string; buildId: string } | undefined {
  const rootMeta = readJsonRecord(join(installRoot, 'install.json'), read);
  const currentDir = typeof rootMeta?.versionDir === 'string' ? rootMeta.versionDir.trim() : '';
  const match = SAFE_VERSION_DIR.exec(currentDir);
  if (match && !currentDir.includes('..')) {
    const build = readBuildFromDir(join(installRoot, 'versions', match[1]!), match[1]!, read);
    if (build) return build;
  }
  return readBuildFromDir(join(installRoot, 'current'), basename(join(installRoot, 'current')), read) ?? undefined;
}

/** Write the plist and (re)load it through `swapRelay()`. darwin only — another platform answers why (no silent no-op). */
export async function installRelayAgent(
  o: { stateDir: string; drain?: boolean; firstCut?: boolean; previous?: boolean; home?: string; installRoot?: string; execPath?: string; cliPath?: string },
  p: InstallPorts = {},
): Promise<{ ok: boolean; detail: string; plistPath?: string; gen?: number; gapMs?: number }> {
  if (!p.startNew && (p.platform ?? process.platform) !== 'darwin') {
    return { ok: false, detail: 'brain relay install: launchd (macOS) only — on Linux run `eln brain relay serve` under your service manager' };
  }
  const home = o.home ?? homedir();
  const installRoot = o.installRoot ?? join(home, '.local', 'share', 'elanous');
  const prev = o.previous ? resolvePreviousBuild(installRoot, p.read, o.cliPath) : null;
  if (prev && !prev.ok) return { ok: false, detail: prev.detail };
  const cliPath = prev ? prev.cliPath : (o.cliPath ?? (o.installRoot ? defaultCliPath(home, o.installRoot) : undefined));
  const expectedBuild = prev
    ? { version: prev.version, buildId: prev.buildId }
    : (o.installRoot ? readCurrentBuildForRoot(installRoot, p.read) : undefined);
  const ports: InstallPorts = expectedBuild
    ? { ...p, expectedBuildId: p.expectedBuildId ?? expectedBuild.buildId, installed: p.installed ?? expectedBuild }
    : p;
  const res = await swapRelay(cliPath ? { ...o, cliPath } : o, ports);
  if (!res.ok) return res;
  if (prev) {
    const nowMs = (p.now ?? Date.now)();
    writePinnedBuild(o.stateDir, {
      versionDir: prev.versionDir,
      cliPath: cliPath!,
      version: prev.version,
      buildId: prev.buildId,
      selectedAt: new Date(nowMs).toISOString(),
    });
    recordFact(join(o.stateDir, 'brain-relay'), {
      event: 'install-previous',
      at: new Date(nowMs),
      versionDir: prev.versionDir,
      version: prev.version,
      buildId: prev.buildId,
    });
    return { ...res, detail: `${res.detail} · previous ${prev.versionDir}` };
  }
  clearPinnedBuild(o.stateDir);
  return res;
}

/** Start the swap in a process of its own: the caller (the guardian's host baseline) has less time than a swap may take. That process
 *  claims the swap itself, so of two started together one ends at once. */
export function installInBackground(argv: readonly string[], home = homedir()): { ok: boolean; detail: string } {
  const other = swapping(swapDir(home));
  if (other) return { ok: true, detail: `a swap is already running (pid ${other})` };
  const child = spawn(argv[0]!, argv.slice(1), { detached: true, stdio: 'ignore' });
  child.on('error', () => {}); // the missing pid below says so
  if (!child.pid) return { ok: false, detail: 'the swap process could not start' };
  child.unref();
  return { ok: true, detail: `swap started in the background (pid ${child.pid})` };
}

export function relayBaseline(p: InstallPorts, home: string, stateDir?: string, installRoot?: string) {
  // The agent is not loaded for a few seconds of a swap; that is no reason to start another one.
  const swap = stateDir ? swapping(swapDir(home)) : null;
  if (swap) return { resident: true, detail: `a swap is running (pid ${swap})` };
  // Under the swap's own lock: a generation that is just being started has no process yet and looks like a dead one.
  const release = stateDir ? claimSwap(swapDir(home)) : null;
  if (stateDir && release) try { sweepDeadGenerations(stateDir, home, p); } finally { release(); }
  const job = relayAgentResident(p, home, stateDir);
  if (!job.resident || !stateDir) return job;
  const installed = installRoot ? readCurrentBuildForRoot(installRoot, p.read) : undefined;
  return residentOps(stateDir, installed ? { ...p, installed } : p).check();
}

function discoverRelayPlists(home: string): { gen: number; label: string; plistPath: string }[] {
  const launchDir = join(home, 'Library', 'LaunchAgents');
  let files: string[];
  try { files = readdirSync(launchDir); } catch { return []; }
  const out: { gen: number; label: string; plistPath: string }[] = [];
  for (const name of files) {
    const m = /^com\.elanous\.brain-relay(?:\.g(\d+))?\.plist$/.exec(name);
    if (!m) continue;
    const gen = m[1] ? Number(m[1]) : 0;
    out.push({ gen, label: genLabel(gen), plistPath: join(launchDir, name) });
  }
  return out.sort((a, b) => b.gen - a.gen);
}

/** Is the relay agent loaded in launchd now (not only a plist on disk)? `launchctl print` answers 0 only for a loaded service. */
export function relayAgentResident(p: InstallPorts = {}, home = homedir(), expectStateDir?: string): { resident: boolean; detail: string } {
  if ((p.platform ?? process.platform) !== 'darwin') return { resident: false, detail: 'launchd (macOS) only' };
  const read = p.read ?? ((x: string) => { try { return readFileSync(x, 'utf8'); } catch { return null; } });
  let gen = 0;
  if (expectStateDir !== undefined) {
    gen = readCurrentGen(join(expectStateDir, 'brain-relay')) ?? 0;
  } else {
    const found = discoverRelayPlists(home);
    if (found.length > 0) {
      gen = found[0]!.gen;
      const topText = read(found[0]!.plistPath);
      const sd = topText ? plistStateDir(topText) : null;
      if (sd) {
        const cur = readCurrentGen(join(sd, 'brain-relay'));
        if (cur !== null) gen = cur;
      }
    }
  }
  const label = genLabel(gen);
  // resident = loaded now AND its plist on disk (a loaded agent whose plist is gone would not start after a reboot → «no» → reinstall)
  const plist = join(home, 'Library', 'LaunchAgents', `${label}.plist`);
  const text = read(plist);
  if (text === null) return { resident: false, detail: `no plist at ${plist} (would not start after a reboot)` };
  const r = (p.launchctl ?? defaultLaunchctl)(['print', `gui/${(p.uid ?? (() => process.getuid?.() ?? 0))()}/${label}`]);
  if (r.status !== 0) return { resident: false, detail: `not loaded (${r.stderr.trim().slice(0, 120) || `launchctl print rc=${r.status}`})` };
  // AND the LOADED job serves the expected state (the HQ baseline asks with --hq) — read from launchd's own view of the job
  // (`launchctl print` environment), not the plist on disk: a plist rewritten under a job loaded from another state dir must not
  // read «yes». A state dir launchd does not show = unknown = «no» → install --hq (bootout ⊕ bootstrap) replaces the job.
  // AND the plist on disk serves it too (that is what a reboot loads) — either side off = «no» → install --hq rewrites and reloads both
  if (expectStateDir !== undefined) {
    const want = expectStateDir.replace(/\/+$/u, '');
    const served = loadedStateDir(r.stdout ?? '');
    if (served !== want) return { resident: false, detail: `the loaded agent serves ${served ?? 'an unknown state dir'}, not ${expectStateDir} (reinstall)` };
    const onDisk = plistStateDir(text);
    if (onDisk !== want) return { resident: false, detail: `the plist on disk serves ${onDisk ?? 'an unknown state dir'}, not ${expectStateDir} — a reboot would start the wrong relay (reinstall)` };
  }
  const state = /\bstate = (\w+)/.exec(r.stdout ?? '')?.[1] ?? 'unknown';
  return { resident: true, detail: `loaded · state ${state}` };
}

/** Pure: the state dir a loaded relay job serves, from `launchctl print` (its environment `ELANOUS_STATE_DIR => <dir>`) · null when absent. */
export function loadedStateDir(printOut: string): string | null {
  // the job's own `environment = { … }` block only (not `inherited environment` / `default environment` — those are not the plist's)
  const block = /^\s*environment = \{\n([\s\S]*?)^\s*\}/mu.exec(printOut)?.[1] ?? '';
  const m = /^\s*ELANOUS_STATE_DIR => (.+?)\s*$/mu.exec(block);
  return m ? m[1]!.replace(/\/+$/u, '') : null;
}

/** Pure: the state dir a rendered relay plist serves (its ELANOUS_STATE_DIR) · null when absent. */
export function plistStateDir(plistText: string): string | null {
  const m = /<key>ELANOUS_STATE_DIR<\/key>\s*<string>([^<]*)<\/string>/u.exec(plistText);
  if (!m) return null;
  return m[1]!.replaceAll('&apos;', "'").replaceAll('&quot;', '"').replaceAll('&gt;', '>').replaceAll('&lt;', '<').replaceAll('&amp;', '&').replace(/\/+$/u, '');
}

function stillLoaded(lc: (args: string[]) => { status: number | null; stderr: string }, domain: string, label = BRAIN_RELAY_LABEL): boolean {
  const r = lc(['print', `${domain}/${label}`]);
  // only launchd's own «no such service» (rc 113 · «Could not find service») proves it is gone — a print that failed otherwise or
  // timed out (rc null) leaves the state unknown, which counts as still loaded (keep the plist, report the failure)
  return r.status !== 113;
}

export function uninstallRelayAgent(p: InstallPorts = {}, home = homedir()): { ok: boolean; detail: string } {
  const found = discoverRelayPlists(home);
  const targets = found.length > 0
    ? found
    : [{ gen: 0, label: BRAIN_RELAY_LABEL, plistPath: join(home, 'Library', 'LaunchAgents', `${BRAIN_RELAY_LABEL}.plist`) }];
  const lc = p.launchctl ?? defaultLaunchctl;
  const remove = p.remove ?? ((x: string) => rmSync(x, { force: true }));
  const domain = `gui/${(p.uid ?? (() => process.getuid?.() ?? 0))()}`;
  const removed: string[] = [];
  const failed: string[] = [];
  for (const t of targets) {
    const out = lc(['bootout', `${domain}/${t.label}`]);
    // a running relay that would not stop keeps its plist (the state stays retryable and visible) — never «removed» while it runs
    if (out.status !== 0 && stillLoaded(lc, domain, t.label)) {
      failed.push(`${t.label}: ${out.stderr.trim()}`);
      continue;
    }
    remove(t.plistPath);
    removed.push(t.plistPath);
  }
  if (failed.length > 0) {
    return { ok: false, detail: `launchctl bootout failed (plist kept): ${failed.join('; ')}` };
  }
  return { ok: true, detail: `stopped and removed ${removed.join(', ')}` };
}
