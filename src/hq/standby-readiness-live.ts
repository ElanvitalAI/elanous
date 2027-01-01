// HQ-STANDBY-READINESS-GRAPH — the live ports of src/hq/standby-readiness.ts: the evidence ledgers (LEDGER.tsv · DRILL.tsv ·
// READY.txt in `ledgerDir`), the standby probes over ssh, the state file, the owner mail and kit/incident. Never imported by tests
// with a real peer: the sim scene and the unit tests build their own HqReadinessIo / HqDrillIo.
// The standby peer is configuration (HQ_BACKUP_PEER · else user config hq.standby) — no host name lives in this file.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { HqReadinessPolicy } from './standby-policy.js';
import { hostPath, hostPathShell } from '../worker/host-layout.js';
import { HQ_STANDBY_DETECTOR, HQ_STANDBY_INCIDENT_KEY, selectStandby, type HqDrillIo, type HqIncidentOutcome, type HqLagAlertState,
  type HqReadinessIo, type HqReadinessRecord, type StandbyMirrorProbe, type StandbySelection } from './standby-readiness.js';

/** <stateRoot>/hq-standby — ready.json (the situation row's source) · state.json (lag alert dedupe) · drill.json (last drill). */
export const hqStandbyHome = (stateRoot: string): string => join(stateRoot, 'hq-standby');
export const hqReadyPath = (stateRoot: string): string => join(hqStandbyHome(stateRoot), 'ready.json');

/** Split an override without changing the legacy single-host form. */
const splitPeers = (value: string | undefined): readonly string[] => (value ?? '').split(/[\s,]+/u).map(v => v.trim()).filter(Boolean);

/** Pure: the first non-empty standby source, retained for existing callers. */
export function pickStandbyPeer(env: string | undefined, userConfig: string | undefined, declared: string | null): string | null {
  return pickStandbyPeers(env, userConfig, declared)[0] ?? null;
}

/** Where liveStandbyPeers reads from — tests pass an isolated config dir / env / user config. */
export interface StandbyPeerSources {
  readonly env?: { readonly HQ_BACKUP_PEER?: string };
  readonly configDir?: string;
  readonly userConfigStandby?: () => string | undefined;
}

/** Pure: split the highest-priority non-empty source into ordered, deduplicated peers. */
export function pickStandbyPeers(env: string | undefined, userConfig: string | undefined, declared: readonly string[] | string | null): readonly string[] {
  for (const values of [splitPeers(env), splitPeers(userConfig), typeof declared === 'string' || declared === null ? splitPeers(declared ?? undefined) : declared]) {
    const peers = [...new Set(values.map(v => v.trim()).filter(Boolean))];
    if (peers.length) return peers;
  }
  return [];
}

/** All standby candidates in priority order: HQ_BACKUP_PEER · user config hq.standby · federation.yaml standby_order. */
export function liveStandbyPeers(src: StandbyPeerSources = {}): readonly string[] {
  const env = (src.env ?? process.env).HQ_BACKUP_PEER;
  let userConfig: string | undefined;
  try {
    userConfig = src.userConfigStandby ? src.userConfigStandby() : (require('../user-config/reader.js') as typeof import('../user-config/reader.js')).getUserConfig().hq?.standby;
  } catch { userConfig = undefined; }
  let declared: readonly string[] = [];
  try {
    const { declaredStandbys } = require('./declaration.js') as typeof import('./declaration.js');
    declared = declaredStandbys(src.configDir);
  } catch { declared = []; }
  return pickStandbyPeers(env, userConfig, declared);
}

/** The first declared standby for legacy callers; explicit overrides are lazy and win. */
export function liveStandbyPeer(src: StandbyPeerSources = {}): string | null {
  const env = splitPeers((src.env ?? process.env).HQ_BACKUP_PEER);
  if (env.length) return env[0] ?? null;
  let userConfig: string | undefined;
  try {
    userConfig = src.userConfigStandby ? src.userConfigStandby() : (require('../user-config/reader.js') as typeof import('../user-config/reader.js')).getUserConfig().hq?.standby;
  } catch { userConfig = undefined; }
  const configured = splitPeers(userConfig);
  if (configured.length) return configured[0] ?? null;
  try {
    const { declaredStandbys } = require('./declaration.js') as typeof import('./declaration.js');
    return declaredStandbys(src.configDir)[0] ?? null;
  } catch { return null; }
}

/** Ordered candidates keep explicit overrides (env · user config) ahead of federation's declared standbys, excluding the HQ itself. */
function standbyCandidates(src: StandbyPeerSources = {}): string[] {
  const { readHqDeclaration, declaredStandbys, hqHostOf } = require('./declaration.js') as typeof import('./declaration.js');
  const hq = hqHostOf(readHqDeclaration(src.configDir));
  let configured: string | undefined;
  try {
    configured = src.userConfigStandby ? src.userConfigStandby() : (require('../user-config/reader.js') as typeof import('../user-config/reader.js')).getUserConfig().hq?.standby;
  } catch { configured = undefined; }
  return [...new Set([...splitPeers((src.env ?? process.env).HQ_BACKUP_PEER), ...splitPeers(configured), ...declaredStandbys(src.configDir)])].filter(host => host !== hq);
}

// Legacy default: ~/.elanous-hqstate-mirror/.mirror-applied
const MIRROR_APPLIED_CMD = `cat ${hostPath('hq', { id: 'state' })}-mirror/.mirror-applied 2>/dev/null`;

function probeMirrorApplied(host: string, remote: typeof ssh): { sec: number | null; unreachable: boolean } {
  let r: ReturnType<typeof ssh>;
  try { r = remote(host, MIRROR_APPLIED_CMD, { timeoutMs: 30_000 }); }
  catch { return { sec: null, unreachable: true }; }
  const first = r.stdout.trim().split(/\s+/u)[0] ?? '';
  if (!/^\d+$/u.test(first)) return { sec: null, unreachable: r.status === null || r.status === 255 };
  const n = Number(first);
  if (r.status === 0 && Number.isSafeInteger(n) && n > 0) return { sec: n, unreachable: false };
  return { sec: null, unreachable: r.status === null || r.status === 255 };
}

/** A reachable host without a valid applied marker is not a mirror holder. */
function selectMirrorStandby(candidates: readonly string[], remote: typeof ssh): { peer: string | null; detail: string; appliedSec?: number } {
  const seen: string[] = [];
  for (const host of candidates) {
    const probed = probeMirrorAppliedClassified(remote, host);
    if (probed.status === 'ok' && probed.appliedSec !== undefined) {
      seen.push(`${host}=mirror-applied`);
      return { peer: host, detail: seen.join(','), appliedSec: probed.appliedSec };
    }
    seen.push(`${host}=${probed.status === 'no-answer' ? 'unreachable' : 'no-applied-mirror'}`);
  }
  return { peer: null, detail: seen.join(',') || 'no-standby-declared' };
}

/** Publish one complete selection per UTC minute. A hard link is an atomic create-if-absent across processes;
 * a killed writer cannot leave a partial published record or a lock that blocks the next attempt. */
function minuteStandby(stateRoot: string, now: Date, candidates: readonly string[], remote: typeof ssh): { peer: string | null; detail: string; appliedSec?: number } {
  const minute = Math.floor(now.getTime() / 60_000);
  if (!Number.isSafeInteger(minute)) return { peer: null, detail: 'selection=invalid-time' };
  const dir = join(hqStandbyHome(stateRoot), 'selection-minutes');
  const target = join(dir, `${minute}.json`);
  const read = (): { peer: string | null; detail: string; appliedSec?: number } => {
    try {
      const record = JSON.parse(readFileSync(target, 'utf8')) as { minute?: unknown; peer?: unknown; detail?: unknown; appliedSec?: unknown };
      if (record.minute === minute && (record.peer === null || (typeof record.peer === 'string' && record.peer.length > 0)) && typeof record.detail === 'string' && record.detail.length > 0) {
        return { peer: record.peer, detail: record.detail, ...(typeof record.appliedSec === 'number' ? { appliedSec: record.appliedSec } : {}) };
      }
    } catch { /* absent or unreadable is not a valid selection */ }
    return { peer: null, detail: 'selection=unreadable-record' };
  };
  try {
    mkdirSync(dir, { recursive: true });
    if (existsSync(target)) return read();
    const selected = selectMirrorStandby(candidates, remote);
    const tmp = mkdtempSync(join(dir, '.pending-'));
    try {
      const source = join(tmp, 'selection.json');
      writeFileSync(source, JSON.stringify({ minute, ...selected }));
      try { linkSync(source, target); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    } finally { rmSync(tmp, { recursive: true, force: true }); }
    // Bound retained records without deleting recent in-flight minutes.
    try {
      for (const name of readdirSync(dir)) {
        const match = /^(\d+)\.json$/u.exec(name);
        if (match && Number(match[1]) < minute - 30) {
          try { rmSync(join(dir, name)); } catch { /* another process already cleaned it */ }
        }
      }
    } catch { /* a cleanup failure must not hide a published selection */ }
    return read();
  } catch { return { peer: null, detail: 'selection=unreadable' }; }
}

/** Compatibility seam for the original single-minute drill: same atomic selection, with the legacy checks contract. */
export function minuteMirrorStandby(stateRoot: string, now: Date, sources: StandbyPeerSources = {}, remote: typeof ssh = ssh): { peer: string | null; checks: string[] } {
  const minute = Math.floor(now.getTime() / 60_000);
  if (!Number.isSafeInteger(minute)) return { peer: null, checks: ['standby selection unavailable'] };
  const dir = join(hqStandbyHome(stateRoot), 'selections');
  const target = join(dir, `${minute}.json`);
  const read = (): { peer: string | null; checks: string[] } => {
    try {
      const record = JSON.parse(readFileSync(target, 'utf8')) as { minute?: unknown; peer?: unknown; checks?: unknown };
      if (record.minute === minute && (record.peer === null || (typeof record.peer === 'string' && record.peer.length > 0)) && Array.isArray(record.checks) && record.checks.every(check => typeof check === 'string')) {
        return { peer: record.peer, checks: [...record.checks] as string[] };
      }
    } catch { /* absent or malformed is not a selection */ }
    return { peer: null, checks: ['standby selection unavailable'] };
  };
  try {
    mkdirSync(dir, { recursive: true });
    if (existsSync(target)) return read();
    const checks: string[] = [];
    let peer: string | null = null;
    for (const candidate of liveStandbyPeers(sources)) {
      const probed = probeMirrorAppliedClassified(remote, candidate);
      if (probed.status === 'ok' && probed.appliedSec !== undefined) {
        peer = candidate;
        checks.push(`${candidate}=mirror applied`);
        break;
      }
      checks.push(`${candidate}=${probed.status === 'no-answer' ? 'unreachable' : 'no applied mirror'}`);
    }
    const tmp = mkdtempSync(join(dir, '.pending-'));
    try {
      const source = join(tmp, 'selection.json');
      writeFileSync(source, JSON.stringify({ minute, peer, checks }));
      try { linkSync(source, target); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    } finally { rmSync(tmp, { recursive: true, force: true }); }
    return read();
  } catch { return { peer: null, checks: ['standby selection unavailable'] }; }
}

/** Read ready.json (null = absent / unreadable). */
export function readHqReady(stateRoot: string): HqReadinessRecord | null {
  try {
    const r = JSON.parse(readFileSync(hqReadyPath(stateRoot), 'utf8')) as HqReadinessRecord;
    return r && typeof r.line === 'string' && typeof r.at === 'string' && (r.verdict === 'ready' || r.verdict === 'not-ready') && Array.isArray(r.red) ? r : null;
  } catch { return null; }
}

const writeAtomic = (path: string, text: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text); renameSync(tmp, path);
};
const readText = (path: string): string | null => { try { return readFileSync(path, 'utf8'); } catch { return null; } };
const LEDGER_HEAD = 'ts\tcmd\tmode\tresult\tseconds\tbytes\tfiles\tdbs_ok\tdetail\n';
const DRILL_HEAD = 'ts\tresult\tpromote_s\treturn_s\tdetail\n';
const appendRow = (path: string, head: string, row: string): void => {
  try { mkdirSync(dirname(path), { recursive: true }); if (!existsSync(path)) writeFileSync(path, head); appendFileSync(path, `${row}\n`); } catch { /* fail-soft: the ready.json is the fact */ }
};

/** ssh with BatchMode (no prompt) · stdin optional · bounded. */
function ssh(peer: string, script: string, o: { input?: string; timeoutMs: number }): { status: number | null; stdout: string } {
  const quoted = `'${script.replaceAll("'", "'\\''")}'`;
  const r = spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', peer, `bash -c ${quoted}`], { input: o.input ?? '', encoding: 'utf8', timeout: o.timeoutMs });
  return { status: r.status, stdout: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

// The remote probe: which brains work there while HQ is gone · promote tool · promote mode.
//   yes = a login of its own (it renews itself) · until:<epoch ms> = only a loan from HQ, good to that time · no = neither.
// The peer reads its own files and prints these words only; no login or part of one crosses the line.
const BRAINS = `const fs=require("node:fs"),h=require("node:os").homedir(),now=Date.now();
const read=p=>{try{return JSON.parse(fs.readFileSync(h+p,"utf8"))}catch{return {}}};
const loans=Object.entries(read("/.elanous/remote-parent-credentials/cli-mirror/auth.json").providers||{}).filter(([k,v])=>/^openai-codex/.test(k)&&v&&v.source==="mirror").map(([,v])=>Number(v.tokens&&v.tokens.expiresAt)||0);
const grok=Object.values(read("/.grok/auth.json")).filter(v=>v&&typeof v==="object"),own=grok.some(v=>typeof v.refresh_token==="string"&&v.refresh_token);
const word=ms=>ms>now?"until:"+Math.floor(ms):"no";
console.log(word(Math.max(0,...loans))+" "+(own?"yes":word(Math.max(0,...grok.map(v=>Date.parse(v.expires_at)||0)))));`;
const REMOTE_PROBE = [
  'export PATH=$HOME/.local/bin:$HOME/.local/share/elanous/bin:$HOME/.bun/bin:/opt/homebrew/bin:$PATH',
  'a=no; [ -s ~/.gemini/antigravity-cli/antigravity-oauth-token ] && a=yes',
  'c=no; claude auth status 2>/dev/null | grep -q "\\"loggedIn\\": true" && c=yes',
  `x=no; g=no; read -r x g <<< "$(bun -e '${BRAINS}' 2>/dev/null || echo 'no no')"`,
  'codex login status >/dev/null 2>&1 && x=yes',
  't=✗; eln hq --help >/dev/null 2>&1 && [ -f ~/.elanous-hqcfg/config.json ] && [ -d "$HOME"/.elanous-hqstate-mirror ] && t=✓',
  'p=수동; h=$(eln hq promote --help 2>/dev/null); [ -n "$h" ] && p="promote·부분승격없음"; echo "$h" | grep -q -- "--partial" && p="promote --partial"',
  'echo "agy=$a claude=$c codex=${x:-no} grok=${g:-no}|$t|$p"',
].join('\n');

/** The incident port over kit/incident (owner · severity from the policy · liaison fan-out through the live io). */
export function kitIncidentPorts(io: import('../kit/incident/index.js').IncidentIo, policy: Pick<HqReadinessPolicy, 'incidentOwner' | 'incidentSeverity'>, now: Date, refs: readonly string[] = []):
  { raise(detail: string): HqIncidentOutcome; resolve(why: string): HqIncidentOutcome } {
  const k = require('../kit/incident/index.js') as typeof import('../kit/incident/index.js');
  return {
    raise: (detail) => k.raise(io, { key: HQ_STANDBY_INCIDENT_KEY, owner: policy.incidentOwner, severity: policy.incidentSeverity, detail, by: HQ_STANDBY_DETECTOR, refs }, now).outcome,
    resolve: (why) => (k.resolve(io, HQ_STANDBY_INCIDENT_KEY, { by: HQ_STANDBY_DETECTOR, why }, now) ? 'resolved' : 'none'),
  };
}

export interface LiveHqPaths { readonly stateRoot: string; readonly ledgerDir: string }

const MIRROR_STAMP_SHELL = hostPathShell(`${hostPath('hq', { id: 'state' })}-mirror/.mirror-applied`);
const MIRROR_APPLIED_PROBE = `if [ -s ${MIRROR_STAMP_SHELL} ]; then cat ${MIRROR_STAMP_SHELL}; else echo __NO_MIRROR__; fi`;

/** Classify a remote `.mirror-applied` probe into ok / no-mirror (answered without mirror) / no-answer (unreachable). */
export function parseMirrorAppliedProbe(r: { status: number | null; stdout: string }): StandbyMirrorProbe {
  const out = r.stdout.trim();
  if (r.status === 0) {
    if (!out || out.includes('__NO_MIRROR__')) return { status: 'no-mirror' };
    const first = out.split(/\s+/u)[0] ?? '';
    if (!/^\d+$/u.test(first)) return { status: 'no-mirror' };
    const n = Number(first);
    return Number.isSafeInteger(n) && n > 0 ? { status: 'ok', appliedSec: n } : { status: 'no-mirror' };
  }
  if (out.includes('__NO_MIRROR__')) return { status: 'no-mirror' };
  return { status: 'no-answer' };
}

function probeMirrorAppliedClassified(remote: typeof ssh, peer: string): StandbyMirrorProbe {
  try { return parseMirrorAppliedProbe(remote(peer, MIRROR_APPLIED_PROBE, { timeoutMs: 30_000 })); }
  catch { return { status: 'no-answer' }; }
}

/** The live readiness io. `dryRun` (stage shadow) judges and writes ready.json only — no mail · no ledger row · no incident. */
export function liveReadinessIo(paths: LiveHqPaths, policy: HqReadinessPolicy, now: Date,
  o: { dryRun?: boolean; peer?: string | null; peers?: readonly string[]; peerSources?: StandbyPeerSources; ssh?: typeof ssh } = {}): HqReadinessIo {
  const remote = o.ssh ?? ssh;
  const candidates = o.peer !== undefined ? (o.peer ? [o.peer] : []) : (o.peers ?? standbyCandidates(o.peerSources));
  let selected: { peer: string | null; detail: string } | null = o.dryRun
    ? (o.peer !== undefined ? { peer: o.peer, detail: o.peer ? 'explicit-peer' : 'no-standby-declared' } : null)
    : minuteStandby(paths.stateRoot, now, candidates, remote);
  const choose = (): { peer: string | null; detail: string } => selected ??= minuteStandby(join(paths.stateRoot, 'shadow'), now, candidates, remote);
  const activePeer = (): string | null => choose().peer;
  // The second word of a marker is the run it came from. It is kept from the look that read the age, so nobody asks the peer twice.
  const stamps = new Map<string, string>();
  const looked: typeof ssh = (peer, script, opts) => {
    const r = remote(peer, script, opts), stamp = /^\d+\s+(\d{8}-\d{6})\s*$/u.exec(r.stdout)?.[1];
    if (stamp) stamps.set(peer, stamp);
    return r;
  };
  const statePath = join(hqStandbyHome(paths.stateRoot), 'state.json');
  const ledger = join(paths.ledgerDir, 'LEDGER.tsv');
  const from = policy.incidentOwner;
  let incident: ReturnType<typeof kitIncidentPorts> | null = null;
  const incidents = (): ReturnType<typeof kitIncidentPorts> | null => {
    if (incident) return incident;
    const live = require('../kit/incident/live.js') as typeof import('../kit/incident/live.js');
    const io = live.liveIncidentIo(paths.stateRoot, live.msgStoreMail(from));
    incident = io ? kitIncidentPorts(io, policy, now, [ledger]) : null;
    return incident;
  };
  return {
    get peer() { return activePeer(); },
    probeMirrorAppliedSec(peerOverride?: string) {
      const peer = peerOverride === undefined ? activePeer() : peerOverride;
      if (!peer) return null;
      if (peerOverride !== undefined) return probeMirrorApplied(peer, looked).sec;
      const probed = probeMirrorAppliedClassified(looked, peer);
      return probed.status === 'ok' ? (probed.appliedSec ?? null) : null;
    },
    mirrorStamp: (peerOverride?: string) => stamps.get(peerOverride ?? activePeer() ?? '') ?? null,
    probeRemote(peerOverride?: string) {
      const peer = peerOverride === undefined ? activePeer() : peerOverride;
      if (!peer) return null;
      const r = remote(peer, REMOTE_PROBE, { timeoutMs: 60_000 });
      const line = r.stdout.trim().split('\n').filter(l => l.includes('|')).pop() ?? '';
      return r.status === 0 && line ? line : null;
    },
    readLedger: () => readText(ledger),
    readDrillLedger: () => readText(join(paths.ledgerDir, 'DRILL.tsv')),
    readState(): HqLagAlertState {
      try { const s = JSON.parse(readFileSync(statePath, 'utf8')) as HqLagAlertState; return typeof s.lagAlertedAtMs === 'number' ? s : { lagAlertedAtMs: 0 }; } catch { return { lagAlertedAtMs: 0 }; }
    },
    writeState(s) { if (!o.dryRun) writeAtomic(statePath, JSON.stringify(s)); },
    writeReady(r) {
      writeAtomic(hqReadyPath(paths.stateRoot), JSON.stringify(r));
      if (!o.dryRun) try { writeAtomic(join(paths.ledgerDir, 'READY.txt'), `${r.at} ${r.line}\n`); } catch { /* ready.json is the fact */ }
    },
    appendLedger(row) { if (!o.dryRun) appendRow(ledger, LEDGER_HEAD, row); },
    mail(key, body) {
      if (o.dryRun) return;
      const live = require('../kit/incident/live.js') as typeof import('../kit/incident/live.js');
      live.msgStoreMail(from)(key, 'OP', `${body} · 원장 ${ledger}`);
    },
    raiseIncident: (detail) => (o.dryRun ? 'none' : incidents()?.raise(detail) ?? 'refused'),
    resolveIncident: (why) => (o.dryRun ? 'none' : incidents()?.resolve(why) ?? 'none'),
  };
}

/** The live drill io shares its minute selection and rechecks before promotion. */
export function liveDrillIo(paths: LiveHqPaths & { readonly simScript: string }, policy: Pick<HqReadinessPolicy, 'incidentOwner'>,
  o: { peer?: string | null; peers?: readonly string[]; peerSources?: StandbyPeerSources; ssh?: typeof ssh; now?: Date;
    promote?: (peer: string, script: string) => string; back?: (peer: string, universe: string) => number | string | null;
    fetchReturnDb?: (peer: string, universe: string, localDbPath: string) => boolean } = {}): HqDrillIo {
  const remote = o.ssh ?? ssh;
  const candidates = o.peer !== undefined ? (o.peer ? [o.peer] : []) : (o.peers ?? standbyCandidates(o.peerSources));
  const now = o.now ?? new Date();
  let selected: ReturnType<typeof minuteStandby> | undefined;
  let detail = '';
  const selectionChecks: string[] = [];
  const choose = (): ReturnType<typeof minuteStandby> => {
    if (!selected) {
      selected = minuteStandby(paths.stateRoot, now, candidates, remote);
      detail = selected.detail;
      for (const part of detail.split(',')) {
        const [host, state] = part.split('=', 2);
        if (host && state === 'mirror-applied') selectionChecks.push(`${host}=mirror applied`);
        else if (host && state === 'unreachable') selectionChecks.push(`${host}=unreachable`);
        else if (host && state === 'no-applied-mirror') selectionChecks.push(`${host}=no applied mirror`);
      }
    }
    return selected;
  };
  const resolve = (): StandbySelection => {
    const chosen = choose();
    return { selected: chosen.peer, appliedSec: chosen.appliedSec ?? null,
      rejected: chosen.detail.split(',').flatMap(part => {
        const m = /^(.*?)=(unreachable|no-applied-mirror)$/.exec(part);
        return m ? [{ peer: m[1]!, reason: m[2] === 'unreachable' ? 'no-answer' as const : 'no-mirror' as const }] : [];
      }) };
  };
  const fetchDb = o.fetchReturnDb ?? ((peer: string, universe: string, localDbPath: string): boolean =>
    spawnSync('rsync', ['-a', `${peer}:${universe}/return.db`, localDbPath], { timeout: 300_000 }).status === 0);
  const ledger = join(paths.ledgerDir, 'LEDGER.tsv');
  return {
    get peer() { return choose().peer; },
    probeMirrorAppliedSec(peerOverride?: string) {
      if (peerOverride !== undefined) return peerOverride ? probeMirrorApplied(peerOverride, remote).sec : null;
      const chosen = choose();
      if (chosen.appliedSec !== undefined) return chosen.appliedSec;
      return chosen.peer ? probeMirrorApplied(chosen.peer, remote).sec : null;
    },
    probeRemote(peerOverride?: string) {
      const peer = peerOverride === undefined ? choose().peer : peerOverride;
      if (!peer) return null;
      const r = remote(peer, REMOTE_PROBE, { timeoutMs: 60_000 });
      const line = r.stdout.trim().split('\\n').filter(l => l.includes('|')).pop() ?? '';
      return r.status === 0 && line ? line : null;
    },
    get selectionDetail() { choose(); return detail; },
    get selectionChecks() { choose(); return selectionChecks; },
    selectStandby: resolve,
    promote(selectedPeer) {
      const peer = selectedPeer === undefined ? choose().peer : selectedPeer;
      if (!peer) return 'no usable standby peer';
      const current = selectMirrorStandby([peer], remote);
      if (!current.peer) {
        detail += `,recheck:${current.detail}`;
        selectionChecks.push(`${peer}=mirror no longer readable`);
        return 'selected standby mirror no longer readable';
      }
      const script = readText(paths.simScript);
      if (script === null) return `switch sim script unreadable: ${paths.simScript}`;
      if (o.promote) return o.promote(peer, script);
      const r = remote(peer, 'KEEP=1 bash -s', { input: script, timeoutMs: 900_000 });
      return `${r.stdout ?? ''}${'stderr' in r ? r.stderr ?? '' : ''}`;
    },
    back(universe, selectedPeer) {
      const peer = selectedPeer === undefined ? choose().peer : selectedPeer;
      const simName = universe.split(/[\\/]/u).pop() ?? '';
      if (!peer) return 'not started: no standby is chosen';
      if (!universe.startsWith('/') || !/^hqsim-[A-Za-z0-9]+$/u.test(simName)) return `not started: «${universe.slice(0, 80)}» is not the folder of a drill, so nothing there was read or removed`;
      if (o.back) return o.back(peer, universe);
      const local = mkdtempSync(join(tmpdir(), 'hq-drill-'));
      try {
        const b = remote(peer, `sqlite3 '${universe}/msg/messages.db' ".backup '${universe}/return.db'"`, { timeoutMs: 120_000 });
        let rows: number | string = 'the mail ledger of the test world could not be copied back';
        if (b.status === 0 && fetchDb(peer, universe, join(local, 'return.db'))) {
          const { Database } = require('bun:sqlite') as typeof import('bun:sqlite');
          const db = new Database(join(local, 'return.db'), { readonly: true });
          try { rows = (db.query("select count(*) as n from msg_messages where body like '[HQ-SIM]%'").get() as { n: number }).n; } catch { rows = 'the copied mail ledger could not be read'; } finally { db.close(); }
        }
        remote(peer, `HOME='${universe}/home' ELANOUS_STATE_DIR='${universe}' PATH=$HOME/.local/share/elanous/bin:$PATH eln --config-dir '${universe}' hq lease release --expected-holder '${peer}' >/dev/null 2>&1; rm -rf '${universe}'`, { timeoutMs: 120_000 });
        return rows;
      } finally { rmSync(local, { recursive: true, force: true }); }
    },
    clockMs: () => Date.now(),
    appendDrill(row) { appendRow(join(paths.ledgerDir, 'DRILL.tsv'), DRILL_HEAD, row); },
    appendLedger(row) { appendRow(ledger, LEDGER_HEAD, row); },
    mail(key, body) {
      const live = require('../kit/incident/live.js') as typeof import('../kit/incident/live.js');
      live.msgStoreMail(policy.incidentOwner)(key, 'OP', `${body} · ${join(paths.ledgerDir, 'DRILL.tsv')}`);
    },
  };
}
