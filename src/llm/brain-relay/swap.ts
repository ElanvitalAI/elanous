// HQ-ACP-RELAY — overlap & handover swap (`swapRelay()`): one door for `install --hq`, guardian baseline, and installer.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  claimSwap,
  isHandoverUrl,
  pidAlive,
  PROOF_PARAM,
  provesGeneration,
  readAllPeers,
  readCurrentGen,
  recordFact,
  relayBuild,
  removePeerInfo,
  residentOps,
  swapDir,
  swapping,
  writeCurrentGen,
  type Health,
  type RelayPeerInfo,
  type RelayStart,
  type ResidentPorts,
} from './resident.js';
import { hqRelayToken, writeRelayUrl } from './serve-facts.js';
import { startupBun } from '../../nexus/install/own-bun.js';

export const BRAIN_RELAY_LABEL = 'com.elanous.brain-relay';

export const genLabel = (gen: number): string => (gen <= 0 ? BRAIN_RELAY_LABEL : `${BRAIN_RELAY_LABEL}.g${gen}`);

export interface RelayAgentSpec {
  label: string;
  plistPath: string;
  programArguments: string[];
  environment: Record<string, string>;
  logPath: string;
}

const xml = (t: string) =>
  t.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');

/** Pure: the agent spec for this host — the installed eln (or the given cli path) serving the relay under `stateDir`. */
export function relayAgentSpec(o: {
  home: string;
  stateDir: string;
  execPath: string;
  cliPath: string;
  pathEnv?: string;
  gen?: number;
}): RelayAgentSpec {
  const home = o.home.replace(/\/+$/u, '');
  const gen = o.gen ?? 0;
  const label = genLabel(gen);
  return {
    label,
    plistPath: join(home, 'Library', 'LaunchAgents', `${label}.plist`),
    programArguments: [
      o.execPath,
      o.cliPath,
      '--config-dir',
      o.stateDir,
      'brain',
      'relay',
      'serve',
      ...(gen > 0 ? ['--gen', String(gen)] : []),
    ],
    // tailscale must be on PATH: the relay binds `tailscale ip -4` (never 0.0.0.0)
    environment: {
      HOME: home,
      PATH: o.pathEnv ?? `${home}/.local/bin:/opt/homebrew/bin:/usr/local/bin:/Applications/Tailscale.app/Contents/MacOS:/usr/bin:/bin`,
      ELANOUS_STATE_DIR: o.stateDir,
      ELANOUS_STATE_DIR_SOURCE: 'explicit',
      ELANOUS_CONFIG_DIR: o.stateDir,
    },
    logPath: join(o.stateDir, 'brain-relay', 'serve.log'),
  };
}

/** Pure: the launchd plist text of a spec (resident: RunAtLoad ⊕ KeepAlive SuccessfulExit=false · one log file). */
export function renderRelayAgentPlist(s: RelayAgentSpec): string {
  const args = s.programArguments.map(a => `    <string>${xml(a)}</string>`).join('\n');
  const env = Object.entries(s.environment)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `    <key>${xml(k)}</key>\n    <string>${xml(v)}</string>`)
    .join('\n');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    `  <string>${xml(s.label)}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    args,
    '  </array>',
    '  <key>EnvironmentVariables</key>',
    '  <dict>',
    env,
    '  </dict>',
    '  <key>RunAtLoad</key>',
    '  <true/>',
    '  <key>KeepAlive</key>',
    '  <dict>',
    '    <key>SuccessfulExit</key>',
    '    <false/>',
    '  </dict>',
    // a relay that cannot start (no tailnet · no token) is not respawned faster than this
    '  <key>ThrottleInterval</key>',
    '  <integer>60</integer>',
    '  <key>StandardOutPath</key>',
    `  <string>${xml(s.logPath)}</string>`,
    '  <key>StandardErrorPath</key>',
    `  <string>${xml(s.logPath)}</string>`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

export interface HandoverHealth {
  pid: number;
  gen: number;
  buildId: string;
  version?: string;
  startedAt: string;
  mainListening: boolean;
  busy: boolean;
}

export interface HandoverPostResult {
  ok: boolean;
  status?: number;
  url?: string;
  bindMs?: number;
  start?: RelayStart;
  error?: string;
}

export interface InstallPorts extends ResidentPorts {
  platform?: NodeJS.Platform;
  write?: (path: string, text: string) => void;
  remove?: (path: string) => void;
  read?: (path: string) => string | null;
  launchctl?: (args: string[]) => { status: number | null; stderr: string; stdout?: string };
  uid?: () => number;
  token?: string | null;
  expectedBuildId?: string;
  startNew?: (gen: number) => { ok: boolean; handoverUrl?: string; pid?: number; detail?: string };
  stopGen?: (gen: number) => void;
  isRelay?: (pid: number) => boolean;
  probeHandover?: (handoverUrl: string) => HandoverHealth | null;
  postHandover?: (handoverUrl: string, path: string, token: string) => HandoverPostResult;
  spawnSync?: typeof spawnSync;
  drainMs?: number;
}

export function defaultLaunchctl(args: string[], timeout?: number) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return (require('./launchctl.js') as typeof import('./launchctl.js')).runLaunchctl(args, timeout);
}

function defaultCliPath(): string {
  const installed = join(homedir(), '.local', 'share', 'elanous', 'current', 'node_modules', 'elanous', 'bin', 'elanous.mjs');
  return existsSync(installed) ? installed : (process.argv[1] ?? installed);
}

/** Ask a relay who it is. With `token` the answer counts only when it proves that key: the swap sends the key to no one else. */
function defaultProbeHandover(handoverUrl: string, timeoutMs: number, spawnFn: typeof spawnSync = spawnSync, token?: string): HandoverHealth | null {
  try {
    if (token !== undefined && !isHandoverUrl(handoverUrl)) return null;
    const endpoint = new URL('/v1/brain/relay/health', handoverUrl), nonce = randomUUID();
    if (token !== undefined) endpoint.searchParams.set(PROOF_PARAM, nonce);
    const r = spawnFn('curl', ['-q', '--noproxy', '*', '-fsS', endpoint.href], { encoding: 'utf8', timeout: timeoutMs });
    if (r.status !== 0) return null;
    const h = JSON.parse(String(r.stdout)) as HandoverHealth;
    return token === undefined || provesGeneration(h, token, nonce, h) ? h : null;
  } catch {
    return null;
  }
}

function defaultPostHandover(
  handoverUrl: string,
  path: string,
  token: string,
  timeoutMs = 10_000,
  spawnFn: typeof spawnSync = spawnSync,
): HandoverPostResult {
  try {
    const endpoint = new URL(path, handoverUrl);
    const safeToken = token.replace(/[\r\n"\\]/gu, '');
    const r = spawnFn(
      'curl',
      ['-q', '--noproxy', '*', '-sS', '-X', 'POST', '-K', '-', endpoint.href],
      {
        input: `header = "Authorization: Bearer ${safeToken}"\n`,
        encoding: 'utf8',
        timeout: timeoutMs,
      },
    );
    if (r.status !== 0) return { ok: false, error: (typeof r.stderr === 'string' ? r.stderr.trim() : '') || `curl rc=${r.status}` };
    return JSON.parse(String(r.stdout)) as HandoverPostResult;
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

function legacyBusyCount(dir: string, health: Health, token: string, spawnFn: typeof spawnSync, timeout: number): number | null {
  if (typeof health.running === 'number' && Number.isFinite(health.running)) return Math.max(0, health.running);
  if (!health.busy) return 0;
  try {
    const url = readFileSync(join(dir, 'url'), 'utf8').split('\n')[0];
    if (!url || !/^https?:\/\/[a-z0-9.:\[\]-]+\/?$/i.test(url)) return null;
    const endpoint = new URL('/v1/brain/relay/status', url);
    const safeToken = token.replace(/[\r\n"\\]/gu, '');
    const result = spawnFn('curl', ['-q', '--noproxy', '*', '-fsS', '-K', '-', endpoint.href], {
      input: `header = "Authorization: Bearer ${safeToken}"\n`, encoding: 'utf8', timeout,
    });
    if (result.status !== 0) return null;
    const status = JSON.parse(String(result.stdout)) as { pid?: number; slots?: { running?: number }[] };
    if (status.pid !== health.pid || !Array.isArray(status.slots) ||
        !status.slots.every(slot => typeof slot.running === 'number' && Number.isFinite(slot.running) && slot.running >= 0)) return null;
    return status.slots.reduce((sum, slot) => sum + slot.running!, 0);
  } catch { return null; }
}

/** Read only locally recorded relay status, and accept only relay-generated UUIDs and timestamps. */
function legacyRunningTurns(dir: string, health: Health, token: string, spawnFn: typeof spawnSync, timeout: number): { id: string; began: string }[] | null {
  try {
    const url = readFileSync(join(dir, 'url'), 'utf8').split('\n')[0];
    if (!url || !/^https?:\/\/[a-z0-9.:\[\]-]+\/?$/i.test(url)) return null;
    const safeToken = token.replace(/[\r\n"\\]/gu, '');
    const result = spawnFn('curl', ['-q', '--noproxy', '*', '-fsS', '-K', '-', new URL('/v1/brain/relay/status', url).href], {
      input: `header = "Authorization: Bearer ${safeToken}"\n`, encoding: 'utf8', timeout,
    });
    if (result.status !== 0) return null;
    const status = JSON.parse(String(result.stdout)) as { pid?: number; runningTurns?: unknown };
    if (status.pid !== health.pid || !Array.isArray(status.runningTurns)) return null;
    const turns: { id: string; began: string }[] = [];
    for (const value of status.runningTurns) {
      if (!value || typeof value !== 'object' || typeof value.id !== 'string' ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.id) ||
          typeof value.began !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value.began) ||
          !Number.isFinite(Date.parse(value.began)) || turns.some(t => t.id === value.id)) return null;
      turns.push({ id: value.id, began: value.began });
    }
    return turns;
  } catch { return null; }
}

/** Remove launchd jobs and plists of superseded generations whose process is gone. */
export function sweepDeadGenerations(stateDir: string, home = homedir(), p: InstallPorts = {}): string[] {
  const dir = join(stateDir, 'brain-relay');
  const currentGen = readCurrentGen(dir) ?? 0;
  const peers = readAllPeers(dir);
  const removed: string[] = [];

  for (const peer of peers) {
    if (!pidAlive(peer.pid) && peer.parkedKeys.length === 0) {
      removePeerInfo(dir, peer.pid);
    }
  }

  if ((p.platform ?? process.platform) !== 'darwin') return removed;
  const launchDir = join(home, 'Library', 'LaunchAgents');
  let files: string[];
  try {
    files = readdirSync(launchDir);
  } catch {
    return removed;
  }

  const lc = p.launchctl ?? defaultLaunchctl;
  const domain = `gui/${(p.uid ?? (() => process.getuid?.() ?? 0))()}`;
  const remove = p.remove ?? ((x: string) => rmSync(x, { force: true }));

  for (const name of files) {
    const m = /^com\.elanous\.brain-relay(?:\.g(\d+))?\.plist$/.exec(name);
    if (!m) continue;
    const gen = m[1] ? Number(m[1]) : 0;
    if (gen === currentGen) continue;
    const label = genLabel(gen);
    const hasLivePeer = peers.some(peer => peer.gen === gen && pidAlive(peer.pid));
    if (hasLivePeer) continue;
    const pr = lc(['print', `${domain}/${label}`]);
    if (pr.status === 0) {
      const pidMatch = /\bpid = (\d+)/.exec(pr.stdout ?? '');
      if (pidMatch && pidAlive(Number(pidMatch[1]))) continue;
      lc(['bootout', `${domain}/${label}`]);
    }
    remove(join(launchDir, name));
    removed.push(label);
  }
  return removed;
}

/**
 * Overlap & handover swap:
 *   a. bootstrap N+1 (main OFF, handover ON)
 *   b. probe N+1 on handover URL until healthy & installed build (else bootout N+1, old keeps serving)
 *   c. tell N POST /v1/brain/relay/handover/yield -> main server stop(false)
 *   d. tell N+1 POST /v1/brain/relay/handover/take -> bind main port (fail -> resume N, bootout N+1)
 *   e. write current-gen = N+1 and url file, release swap lock (old drains & exits by itself)
 * Legacy g0 -> g1 requires explicit first-cut and may cut answers after the drain budget.
 */
export async function swapRelay(
  o: { stateDir: string; drain?: boolean; firstCut?: boolean; home?: string; execPath?: string; cliPath?: string },
  p: InstallPorts = {},
): Promise<{ ok: boolean; detail: string; plistPath?: string; gen?: number; gapMs?: number }> {
  if (!p.startNew && (p.platform ?? process.platform) !== 'darwin') {
    return { ok: false, detail: 'brain relay install: launchd (macOS) only — on Linux run `eln brain relay serve` under your service manager' };
  }
  // Claimed before the key is looked up: the guardian that started this looks again at once and must see that a swap runs.
  const dir = swapDir(o.home ?? homedir()), release = claimSwap(dir);
  if (!release) return claimedByOther(dir);
  let token: string | null = null, why = '';
  try { token = p.token !== undefined ? p.token : await hqRelayToken(); }
  catch (e) { why = ` (${String(e).slice(0, 200)})`; }
  if (!token?.trim()) {
    release();
    return notStarted(join(o.stateDir, 'brain-relay'), `brain relay: no token — store one with \`eln secret set brain-relay\` (or ELANOUS_BRAIN_RELAY_TOKEN); swap not started${why}`);
  }
  return swapRelayWithToken(o, p, token, release);
}

/** A swap in the background has no one to read its answer: why it did not start is kept with the other facts. */
function notStarted(dir: string, detail: string): { ok: false; detail: string } {
  recordFact(dir, { event: 'swap-not-started', at: new Date().toISOString(), detail });
  return { ok: false, detail };
}

function claimedByOther(dir: string): { ok: false; detail: string } {
  const other = swapping(dir);
  return { ok: false, detail: other ? `another swap is running (pid ${other})` : 'the swap could not be locked' };
}

/** Is this process a brain relay now? */
function isRelayProcess(pid: number): boolean {
  const r = spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8', timeout: 2_000 });
  // An unread process list says nothing: it counts as a relay, and the next round looks again.
  return r.error || r.status === null ? true : /\bbrain relay\b/.test(r.stdout);
}
/** How long the serving relay has been silent: a relay that works writes its capacity row every minute. */
function silentFor(dir: string, now: number): number {
  const at = ['capacity.json', 'url'].map(f => { try { return statSync(join(dir, f)).mtimeMs; } catch { return 0; } });
  return now - Math.max(...at);
}

/** Synchronous swap body for callers that already hold the resolved token. */
export function swapRelayWithToken(
  o: { stateDir: string; drain?: boolean; firstCut?: boolean; home?: string; execPath?: string; cliPath?: string },
  p: InstallPorts,
  token: string,
  claimed?: () => void,
): { ok: boolean; detail: string; plistPath?: string; gen?: number; gapMs?: number } {
  if (!token.trim()) return { ok: false, detail: 'brain relay: no token; swap not started' };
  const home = o.home ?? homedir();
  const ops = residentOps(o.stateDir, p);
  const lc = p.launchctl ?? ((args: string[]) => defaultLaunchctl(args, ops.policy.launchctl));
  const domain = `gui/${(p.uid ?? (() => process.getuid?.() ?? 0))()}`;
  const sDir = swapDir(home);
  const release = claimed ?? claimSwap(sDir);
  if (!release) return claimedByOther(sDir);

  const dir = join(o.stateDir, 'brain-relay');
  const write = p.write ?? ((path: string, text: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); });
  const remove = p.remove ?? ((path: string) => rmSync(path, { force: true }));
  const read = p.read ?? ((path: string) => { try { return readFileSync(path, 'utf8'); } catch { return null; } });
  const spawnFn = p.spawnSync ?? spawnSync;
  const probeHandover = p.probeHandover ?? ((u: string) => defaultProbeHandover(u, ops.policy.probe, spawnFn, token));
  const probeLegacy = p.probeHandover ?? ((u: string) => defaultProbeHandover(u, ops.policy.probe, spawnFn));
  const postHandover = p.postHandover ?? ((u: string, path: string, tok: string) => defaultPostHandover(u, path, tok, 10_000, spawnFn));
  const expectedBuildId = p.expectedBuildId ?? relayBuild().buildId;
  const drainBudgetMs = p.drainMs ?? ops.policy.drain;
  let legacyDrainOwned = false;

  try {
    const recordedGen = readCurrentGen(dir) ?? 0;
    const livePeers = readAllPeers(dir).filter(peer => pidAlive(peer.pid));
    const proven = livePeers.flatMap(peer => {
      let h = probeHandover(peer.handoverUrl);
      if ((!h || h.pid !== peer.pid || h.gen !== peer.gen) && peer.gen === recordedGen && pidAlive(peer.pid)) {
        const end = ops.now() + ops.policy.verify;
        while (ops.now() < end && pidAlive(peer.pid)) {
          // Allow a temporarily unresponsive live relay time to answer before retrying its identity probe.
          ops.sleep(Math.min(ops.policy.poll, end - ops.now()));
          h = probeHandover(peer.handoverUrl);
          if (h?.pid === peer.pid && h.gen === peer.gen) break;
        }
      }
      return h?.pid === peer.pid && h.gen === peer.gen ? [{ peer, h }] : [];
    });
    if (livePeers.some(peer => peer.gen === recordedGen && pidAlive(peer.pid) && !proven.some(x => x.peer.pid === peer.pid)))
      return notStarted(dir, `the recorded relay generation g${recordedGen} is alive but its handover identity cannot be verified; it keeps serving`);
    const owners = proven.filter(x => x.h.mainListening).map(x => x.peer);
    if (owners.length > 1) return ops.fail('Multiple relay generations report owning the main listener; swap stopped');
    const currentGen = owners[0]?.gen ?? recordedGen;
    if (currentGen !== recordedGen) {
      writeCurrentGen(dir, currentGen);
      recordFact(dir, { event: 'generation-recovered', at: new Date(ops.now()).toISOString(), recordedGen, currentGen, pid: owners[0]!.pid });
    }
    const nextGen = currentGen + 1;
    const oldPeer: RelayPeerInfo | undefined = owners[0] ?? proven.find(x => x.peer.gen === currentGen)?.peer;
    const firstLook = !oldPeer && currentGen === 0 ? ops.probe() : null;
    let answered: Health | null = null;
    // A relay whose process lives but does not answer is busy, not gone. A swap beside it can only fail at its port. The number in the
    // address file counts only while it names a relay: after a restart another program may have it.
    let stuckGen: number | null = null;
    const servingPid = Number(read(join(dir, 'url'))?.split('\n')[1]);
    if (!oldPeer && !firstLook && pidAlive(servingPid) && (p.isRelay ?? isRelayProcess)(servingPid)) {
      const answerEnd = ops.now() + ops.policy.verify;
      // why: the serving relay may be busy with other questions: ask it again until verify_ms ends
      while (!answered && ops.now() < answerEnd) { ops.sleep(ops.policy.poll); answered = ops.probe(); }
      if (!answered && silentFor(dir, ops.now()) >= ops.policy.stuckAfter) stuckGen = currentGen;
      else if (!answered || currentGen !== 0) return notStarted(dir, `the serving relay (pid ${servingPid}) lives and ${answered ? 'answers again' : 'does not answer'}; it keeps serving`);
    }
    const legacyHealth = firstLook ?? answered;
    const oldPid = oldPeer?.pid ?? legacyHealth?.pid;
    const isLegacySwap = currentGen === 0 && !oldPeer && legacyHealth !== null;
    const busyAtStart = isLegacySwap ? legacyBusyCount(dir, legacyHealth, token, spawnFn, ops.policy.probe) : 0;
    if (isLegacySwap && !o.firstCut) {
      return notStarted(dir, 'Legacy relay remains serving; first migration requires install --hq --first-cut');
    }

    recordFact(dir, {
      event: 'swap-start',
      at: new Date(ops.now()).toISOString(),
      fromGen: currentGen,
      toGen: nextGen,
      oldPid: oldPid ?? null,
    });

    const spec = relayAgentSpec({
      home,
      stateDir: o.stateDir,
      execPath: o.execPath ?? startupBun(),
      cliPath: o.cliPath ?? defaultCliPath(),
      gen: nextGen,
    });

    const bootoutGen = (gen: number) => {
      if (p.stopGen) {
        p.stopGen(gen);
        return;
      }
      const lbl = genLabel(gen);
      lc(['bootout', `${domain}/${lbl}`]);
      remove(join(home, 'Library', 'LaunchAgents', `${lbl}.plist`));
    };

    // Step a: bootstrap generation N+1 (starts with main listener OFF, handover listener ON).
    let spawnedHandoverUrl: string | undefined;
    if (p.startNew) {
      const started = p.startNew(nextGen);
      if (!started.ok) {
        recordFact(dir, { event: 'swap-fallback', at: new Date(ops.now()).toISOString(), fromGen: currentGen, toGen: nextGen, reason: 'start-failed' });
        return ops.fail(started.detail ?? 'failed to start new relay generation');
      }
      spawnedHandoverUrl = started.handoverUrl;
    } else {
      const previous = read(spec.plistPath);
      write(spec.plistPath, renderRelayAgentPlist(spec));
      if (!p.write) mkdirSync(dirname(spec.logPath), { recursive: true });
      const bootstrap = () => lc(['bootstrap', domain, spec.plistPath]);
      let boot = bootstrap();
      for (
        const end = ops.now() + ops.policy.bootstrapWait;
        ops.now() < end && boot.status !== 0 && (boot.status === 5 || /EIO|input\/output error/i.test(boot.stderr));
      ) {
        ops.sleep(ops.policy.poll); // launchd refuses a start until the previous job is gone: ask again each poll
        boot = bootstrap();
      }
      if (boot.status !== 0) {
        // A timed-out bootstrap may still have loaded the new generation. Preserve its plist
        // unless launchd confirms it is absent, including after a failed cleanup attempt.
        const target = `${domain}/${spec.label}`;
        let state = lc(['print', target]);
        if (state.status === 0) {
          lc(['bootout', target]);
          state = lc(['print', target]);
        }
        if (state.status !== 113) {
          recordFact(dir, { event: 'swap-fallback', at: new Date(ops.now()).toISOString(), fromGen: currentGen, toGen: nextGen, reason: 'bootstrap-state-unknown' });
          return ops.fail(`launchctl bootstrap failed: ${boot.stderr.trim()} (replacement state unknown; plist kept)`);
        }
        if (previous !== null) write(spec.plistPath, previous);
        else remove(spec.plistPath);
        recordFact(dir, { event: 'swap-fallback', at: new Date(ops.now()).toISOString(), fromGen: currentGen, toGen: nextGen, reason: 'bootstrap-failed' });
        return ops.fail(`launchctl bootstrap failed: ${boot.stderr.trim()}`);
      }
    }

    // Step b: probe N+1 on its handover URL until healthy and on the installed build (verify_ms).
    let newHandoverUrl = spawnedHandoverUrl;
    let newHealth: HandoverHealth | null = null;
    const verifyEnd = ops.now() + ops.policy.verify;
    while (ops.now() <= verifyEnd) {
      if (!newHandoverUrl) {
        const peer = readAllPeers(dir).find(x => x.gen === nextGen && pidAlive(x.pid));
        if (peer) newHandoverUrl = peer.handoverUrl;
      }
      if (newHandoverUrl || p.probeHandover) {
        const h = probeHandover(newHandoverUrl ?? '');
        if (h && h.gen === nextGen && h.buildId === expectedBuildId && h.pid !== oldPid) {
          newHealth = h;
          newHandoverUrl = newHandoverUrl ?? '';
          break;
        }
      }
      const left = verifyEnd - ops.now();
      if (left <= 0) break;
      ops.sleep(Math.min(left, ops.policy.poll)); // the new generation is not healthy yet: probe again until verify_ms ends
    }

    if (newHandoverUrl === undefined || !newHealth) {
      bootoutGen(nextGen);
      recordFact(dir, { event: 'swap-fallback', at: new Date(ops.now()).toISOString(), fromGen: currentGen, toGen: nextGen, reason: 'verify-failed' });
      return ops.fail('Relay bootstrap succeeded but the new build did not answer healthy on its handover port');
    }

    // Legacy has no listener handover: only explicit first-cut may drain and stop it.
    if (isLegacySwap) {
      const drainStart = ops.now();
      const drainEnd = drainStart + drainBudgetMs;
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'drain'), JSON.stringify({ pid: legacyHealth.pid, end: drainEnd + 60_000 }));
      legacyDrainOwned = true;
      let lastHealth: Health | null = legacyHealth;
      while (ops.now() < drainEnd) {
        ops.sleep(Math.min(ops.policy.poll, drainEnd - ops.now())); // allow admitted legacy answers to finish before the explicit cut
        lastHealth = ops.probe();
        if (lastHealth && !lastHealth.busy) break;   // nothing is left to wait for, and every new question is refused meanwhile
      }
      const drainedMs = ops.now() - drainStart;
      const count = lastHealth ? legacyBusyCount(dir, lastHealth, token, spawnFn, ops.policy.probe) : null;
      const legacyPlist = join(home, 'Library', 'LaunchAgents', `${genLabel(0)}.plist`);
      const legacyPlistText = read(legacyPlist);
      if (legacyPlistText === null) {
        rmSync(join(dir, 'drain'), { force: true });
        bootoutGen(nextGen);
        return ops.fail('Legacy relay plist is missing; cannot safely restore g0 if take fails');
      }
      const turns = lastHealth ? legacyRunningTurns(dir, lastHealth, token, spawnFn, ops.policy.probe) : null;
      const cut = turns === null ? count : turns.length;
      const cutAt = new Date(ops.now()).toISOString();
      if (turns !== null) {
        for (const turn of turns) recordFact(dir, { event: 'turn-cut', id: turn.id, at: cutAt, reason: 'legacy-relay-swap' });
      } else if (cut !== 0) {
        recordFact(dir, { event: 'turn-cut', at: cutAt, reason: 'legacy-relay-swap', count: cut, detail: 'ids not known' });
      }
      const gapStart = ops.now();
      try { bootoutGen(0); } finally { rmSync(join(dir, 'drain'), { force: true }); }
      const take = postHandover(newHandoverUrl, '/v1/brain/relay/handover/take', token);
      if (!take.ok) {
        bootoutGen(nextGen);
        let restored = false;
        try {
          write(legacyPlist, legacyPlistText);
          const boot = lc(['bootstrap', domain, legacyPlist]);
          if (boot.status === 0) {
            const endpoint = read(join(dir, 'url'))?.split('\n')[0];
            const end = ops.now() + ops.policy.verify;
            while (endpoint && ops.now() <= end) {
              const health = probeLegacy(endpoint);
              if (health && health.pid !== newHealth.pid && health.pid !== legacyHealth.pid) { restored = true; break; }
              const left = end - ops.now();
              if (left <= 0) break;
              ops.sleep(Math.min(left, ops.policy.poll)); // give the restored legacy process time to bind before probing again
            }
          }
        } catch { /* the breach below reports an unsuccessful restore */ }
        recordFact(dir, {
          event: 'first-swap',
          at: new Date(ops.now()).toISOString(),
          attempted: true,
          busyAtStart,
          drainedMs,
          cut,
          swapped: false,
        });
        recordFact(dir, { event: 'swap-fallback', at: new Date(ops.now()).toISOString(), fromGen: 0, toGen: nextGen, reason: 'legacy-take-failed' });
        return ops.fail(`New relay g1 could not bind main port: ${take.error ?? 'unknown'}; ${restored ? 'legacy g0 restored and answering' : 'BREACH: legacy g0 could not be verified on the main port'}`);
      }
      const gapMs = ops.now() - gapStart;
      writeCurrentGen(dir, nextGen);
      if (take.url) writeRelayUrl(take.url, join(dir, 'url'), newHealth.pid, take.start ?? { ...relayBuild(), pid: newHealth.pid, startedAt: newHealth.startedAt });
      recordFact(dir, {
        event: 'first-swap',
        at: new Date(ops.now()).toISOString(),
        attempted: true,
        busyAtStart,
        drainedMs,
        cut,
        swapped: true,
      });
      recordFact(dir, { event: 'swap-done', at: new Date(ops.now()).toISOString(), fromGen: 0, toGen: nextGen, gapMs, oldPid: legacyHealth.pid, newPid: newHealth.pid });
      return { ok: true, detail: `swapped legacy g0 -> g${nextGen} (gap ${gapMs}ms)`, plistPath: spec.plistPath, gen: nextGen, gapMs };
    }

    // Step c: tell old N POST /v1/brain/relay/handover/yield (stops main listener only).
    const gapStart = ops.now();
    if (oldPeer && pidAlive(oldPeer.pid)) {
      const yielded = postHandover(oldPeer.handoverUrl, '/v1/brain/relay/handover/yield', token);
      if (!yielded.ok) {
        // A timeout may have delivered the request despite losing its reply. Resume first.
        postHandover(oldPeer.handoverUrl, '/v1/brain/relay/handover/resume', token);
        bootoutGen(nextGen);
        recordFact(dir, { event: 'swap-fallback', at: new Date(ops.now()).toISOString(), fromGen: currentGen, toGen: nextGen, reason: 'yield-failed' });
        return ops.fail(`Old relay g${currentGen} did not yield (${yielded.error ?? 'unknown'}); swap aborted`);
      }
    }

    // Step d: tell N+1 POST /v1/brain/relay/handover/take (binds main port, retries 50ms up to 5s).
    if (stuckGen !== null) {
      recordFact(dir, { event: 'stuck-stopped', at: new Date(ops.now()).toISOString(), gen: stuckGen, pid: servingPid, silentMs: silentFor(dir, ops.now()) });
      bootoutGen(stuckGen);
    }
    let take = postHandover(newHandoverUrl, '/v1/brain/relay/handover/take', token);
    for (const end = ops.now() + ops.policy.bootstrapWait; stuckGen !== null && !take.ok && ops.now() < end;) {
      // why: launchd ends a process that does not listen only after its own grace time, and the port is free then
      ops.sleep(ops.policy.poll);
      take = postHandover(newHandoverUrl, '/v1/brain/relay/handover/take', token);
    }
    if (!take.ok) {
      if (oldPeer && pidAlive(oldPeer.pid)) {
        postHandover(oldPeer.handoverUrl, '/v1/brain/relay/handover/resume', token);
      }
      bootoutGen(nextGen);
      recordFact(dir, { event: 'swap-fallback', at: new Date(ops.now()).toISOString(), fromGen: currentGen, toGen: nextGen, reason: 'take-failed' });
      return ops.fail(`New relay g${nextGen} could not bind main port (${take.error ?? 'unknown'}); old relay resumed`);
    }
    const gapMs = ops.now() - gapStart;

    // Step e: write current-gen = N+1 and url file, confirm take to old N, release lock.
    writeCurrentGen(dir, nextGen);
    if (take.url) {
      writeRelayUrl(take.url, join(dir, 'url'), newHealth.pid, take.start ?? { ...relayBuild(), pid: newHealth.pid, startedAt: newHealth.startedAt });
    }
    if (oldPeer && pidAlive(oldPeer.pid)) {
      postHandover(oldPeer.handoverUrl, '/v1/brain/relay/handover/confirm', token);
    }
    recordFact(dir, {
      event: 'swap-done',
      at: new Date(ops.now()).toISOString(),
      fromGen: currentGen,
      toGen: nextGen,
      gapMs,
      oldPid: oldPeer?.pid ?? null,
      newPid: newHealth.pid,
    });
    return { ok: true, detail: `swapped g${currentGen} -> g${nextGen} (gap ${gapMs}ms)`, plistPath: spec.plistPath, gen: nextGen, gapMs };
  } catch (e) {
    return ops.fail(String(e));
  } finally {
    if (legacyDrainOwned) rmSync(join(dir, 'drain'), { force: true });
    release();
  }
}
