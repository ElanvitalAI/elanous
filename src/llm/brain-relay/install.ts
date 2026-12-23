// HQ-ACP-RELAY — `eln brain relay install|uninstall`: the relay as a resident launchd agent on HQ (KeepAlive · RunAtLoad).
// 🔗 내부 문서 `WORKER-UNIFY` §20-6. The guardian's host baseline (graphs/loop-agents/guardian/host-baseline.yaml
// `brain-relay-resident` · on: self = HQ) senses «loaded ⊕ plist ⊕ the loaded job serves the HQ state (launchctl print)» (`resident --hq`) and runs `install --hq` when not — so whichever host holds HQ ends
// up serving the relay, and a reboot brings it back. The plist pins the state dir of the process that installed it (the HQ state),
// so the relay reads the same secret store (`brain-relay`) and writes its URL where the fleet conductor reads it.
import { claimSwap, residentOps, swapDir, swapping, type ResidentPorts } from './resident.js';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { startupBun } from '../../nexus/install/own-bun.js';

export const BRAIN_RELAY_LABEL = 'com.elanous.brain-relay';

export interface RelayAgentSpec { label: string; plistPath: string; programArguments: string[]; environment: Record<string, string>; logPath: string }

const xml = (t: string) => t.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');

/** Pure: the agent spec for this host — the installed eln (or the given cli path) serving the relay under `stateDir`. */
export function relayAgentSpec(o: { home: string; stateDir: string; execPath: string; cliPath: string; pathEnv?: string }): RelayAgentSpec {
  const home = o.home.replace(/\/+$/u, '');
  return {
    label: BRAIN_RELAY_LABEL,
    plistPath: join(home, 'Library', 'LaunchAgents', `${BRAIN_RELAY_LABEL}.plist`),
    programArguments: [o.execPath, o.cliPath, '--config-dir', o.stateDir, 'brain', 'relay', 'serve'],
    // tailscale must be on PATH: the relay binds `tailscale ip -4` (never 0.0.0.0)
    environment: { HOME: home, PATH: o.pathEnv ?? `${home}/.local/bin:/opt/homebrew/bin:/usr/local/bin:/Applications/Tailscale.app/Contents/MacOS:/usr/bin:/bin`,
      ELANOUS_STATE_DIR: o.stateDir, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_CONFIG_DIR: o.stateDir },
    logPath: join(o.stateDir, 'brain-relay', 'serve.log'),
  };
}

/** Pure: the launchd plist text of a spec (resident: RunAtLoad ⊕ KeepAlive · one log file). */
export function renderRelayAgentPlist(s: RelayAgentSpec): string {
  const args = s.programArguments.map(a => `    <string>${xml(a)}</string>`).join('\n');
  const env = Object.entries(s.environment).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `    <key>${xml(k)}</key>\n    <string>${xml(v)}</string>`).join('\n');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">', '<dict>',
    '  <key>Label</key>', `  <string>${xml(s.label)}</string>`,
    '  <key>ProgramArguments</key>', '  <array>', args, '  </array>',
    '  <key>EnvironmentVariables</key>', '  <dict>', env, '  </dict>',
    '  <key>RunAtLoad</key>', '  <true/>',
    '  <key>KeepAlive</key>', '  <true/>',
    // a relay that cannot start (no tailnet · no token) is not respawned faster than this
    '  <key>ThrottleInterval</key>', '  <integer>60</integer>',
    '  <key>StandardOutPath</key>', `  <string>${xml(s.logPath)}</string>`,
    '  <key>StandardErrorPath</key>', `  <string>${xml(s.logPath)}</string>`,
    '</dict>', '</plist>', '',
  ].join('\n');
}

export interface InstallPorts extends ResidentPorts {
  platform?: NodeJS.Platform;
  write?: (path: string, text: string) => void;
  remove?: (path: string) => void;
  read?: (path: string) => string | null;
  launchctl?: (args: string[]) => { status: number | null; stderr: string; stdout?: string };
  uid?: () => number;
}

function defaultCliPath(): string {
  // the installed launcher's entry (the same one the HQ services run) · else this process's own entry
  const installed = join(homedir(), '.local', 'share', 'elanous', 'current', 'node_modules', 'elanous', 'bin', 'elanous.mjs');
  return existsSync(installed) ? installed : (process.argv[1] ?? installed);
}

/** Write the plist and (re)load it. darwin only — another platform answers why (no silent no-op). */
export function installRelayAgent(o: { stateDir: string; drain?: boolean; home?: string; execPath?: string; cliPath?: string }, p: InstallPorts = {}): { ok: boolean; detail: string; plistPath?: string } {
  if ((p.platform ?? process.platform) !== 'darwin') return { ok: false, detail: 'brain relay install: launchd (macOS) only — on Linux run `eln brain relay serve` under your service manager' };
  const spec = relayAgentSpec({ home: o.home ?? homedir(), stateDir: o.stateDir, execPath: o.execPath ?? startupBun(), cliPath: o.cliPath ?? defaultCliPath() });
  const ops = residentOps(o.stateDir, p);
  const lc = p.launchctl ?? ((args: string[]) => defaultLaunchctl(args, ops.policy.launchctl));
  const domain = `gui/${(p.uid ?? (() => process.getuid?.() ?? 0))()}`;
  const dir = swapDir(o.home ?? homedir()), release = claimSwap(dir);
  if (!release) { const other = swapping(dir); return { ok: false, detail: other ? `another swap is running (pid ${other})` : 'the swap could not be locked' }; }
  try {
    const oldPid = ops.probe()?.pid;
    if (o.drain && (oldPid || existsSync(join(o.stateDir, 'brain-relay', 'url')))) ops.drain(oldPid);
    // a previous copy first: one that will not stop stays as it is (its plist untouched) and the install reports why
    const out = lc(['bootout', `${domain}/${BRAIN_RELAY_LABEL}`]);
    if (out.status !== 0 && stillLoaded(lc, domain)) {
      const detail = `launchctl bootout failed (plist untouched): ${out.stderr.trim()}`;
      return ops.probe() ? { ok: false, detail } : ops.fail(detail);
    }
    const write = p.write ?? ((path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); });
    const previous = (p.read ?? ((path) => { try { return readFileSync(path, 'utf8'); } catch { return null; } }))(spec.plistPath);
    write(spec.plistPath, renderRelayAgentPlist(spec));
    if (!p.write) mkdirSync(dirname(spec.logPath), { recursive: true });
    const bootstrapWithRetry = () => {
      let r = lc(['bootstrap', domain, spec.plistPath]);
      for (const end = ops.now() + ops.policy.bootstrapWait; ops.now() < end && r.status !== 0 &&
        (r.status === 5 || /EIO|input\/output error/i.test(r.stderr));) {
        ops.sleep(ops.policy.poll); // Give launchd time to recover before retrying bootstrap.
        r = lc(['bootstrap', domain, spec.plistPath]);
      }
      return r;
    };
    const boot = bootstrapWithRetry();
    const rollback = (why: string) => {
      if (previous === null) return ops.fail(`${why} (plist kept · the baseline retries)`);
      if (boot.status === 0) lc(['bootout', `${domain}/${BRAIN_RELAY_LABEL}`]);
      write(spec.plistPath, previous);
      const back = bootstrapWithRetry();
      if (back.status === 0) {
        for (const end = ops.now() + ops.policy.verify; ;) {
          const h = ops.probe();
          if ((h && h.pid !== oldPid) || ops.now() >= end) break;
          ops.sleep(ops.policy.poll); // Allow the restored relay time to start before probing again.
        }
        return ops.fail(`${why} (previous plist restored and restarted)`);
      }
      return ops.fail(`${why} (previous plist restored · restart failed: ${back.stderr.trim()} · the baseline retries)`);
    };
    if (boot.status === 0 && !ops.verify(oldPid)) return rollback('Relay bootstrap succeeded but the new build did not answer on its port');
    if (boot.status === 0) return { ok: true, detail: `installed ${spec.plistPath} · loaded in ${domain} · log ${spec.logPath}`, plistPath: spec.plistPath };
    // not loaded now: a plist stays on disk either way (the previous one restored, else the new one) so a reboot still starts the relay
    // (RunAtLoad) · the baseline senses «not loaded» (`eln brain relay resident`), not the file, so it installs again on its next pass
    return rollback(`launchctl bootstrap failed: ${boot.stderr.trim()}`);
  } catch (e) { return ops.fail(String(e)); } finally { release(); }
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

export function relayBaseline(p: InstallPorts, home: string, stateDir?: string) {
  // The agent is not loaded for a few seconds of a swap; that is no reason to start another one.
  const swap = stateDir ? swapping(swapDir(home)) : null;
  if (swap) return { resident: true, detail: `a swap is running (pid ${swap})` };
  const job = relayAgentResident(p, home, stateDir);
  return job.resident && stateDir ? residentOps(stateDir, p).check() : job;
}

/** Is the relay agent loaded in launchd now (not only a plist on disk)? `launchctl print` answers 0 only for a loaded service. */
export function relayAgentResident(p: InstallPorts = {}, home = homedir(), expectStateDir?: string): { resident: boolean; detail: string } {
  if ((p.platform ?? process.platform) !== 'darwin') return { resident: false, detail: 'launchd (macOS) only' };
  // resident = loaded now AND its plist on disk (a loaded agent whose plist is gone would not start after a reboot → «no» → reinstall)
  const plist = join(home, 'Library', 'LaunchAgents', `${BRAIN_RELAY_LABEL}.plist`);
  const text = (p.read ?? ((x) => { try { return readFileSync(x, 'utf8'); } catch { return null; } }))(plist);
  if (text === null) return { resident: false, detail: `no plist at ${plist} (would not start after a reboot)` };
  const r = (p.launchctl ?? defaultLaunchctl)(['print', `gui/${(p.uid ?? (() => process.getuid?.() ?? 0))()}/${BRAIN_RELAY_LABEL}`]);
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

const defaultLaunchctl = (args: string[], timeout?: number) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return (require('./launchctl.js') as typeof import('./launchctl.js')).runLaunchctl(args, timeout);
};
/** After a failed bootout: is the agent still loaded? Asked of launchd itself (`launchctl print` rc 0 = loaded) — an error text is
 *  never taken to mean «not loaded». */
function stillLoaded(lc: (args: string[]) => { status: number | null; stderr: string }, domain: string): boolean {
  const r = lc(['print', `${domain}/${BRAIN_RELAY_LABEL}`]);
  // only launchd's own «no such service» (rc 113 · «Could not find service») proves it is gone — a print that failed otherwise or
  // timed out (rc null) leaves the state unknown, which counts as still loaded (keep the plist, report the failure)
  return !(r.status === 113 || /could not find service/i.test(r.stderr));
}

export function uninstallRelayAgent(p: InstallPorts = {}, home = homedir()): { ok: boolean; detail: string } {
  const path = join(home, 'Library', 'LaunchAgents', `${BRAIN_RELAY_LABEL}.plist`);
  const lc = p.launchctl ?? defaultLaunchctl;
  const domain = `gui/${(p.uid ?? (() => process.getuid?.() ?? 0))()}`;
  const out = lc(['bootout', `${domain}/${BRAIN_RELAY_LABEL}`]);
  // a running relay that would not stop keeps its plist (the state stays retryable and visible) — never «removed» while it runs
  if (out.status !== 0 && stillLoaded(lc, domain)) return { ok: false, detail: `launchctl bootout failed (plist kept): ${out.stderr.trim()}` };
  (p.remove ?? ((x) => rmSync(x, { force: true })))(path);
  return { ok: true, detail: `stopped and removed ${path}` };
}
