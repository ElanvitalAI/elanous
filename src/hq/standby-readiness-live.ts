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

/** Pure (HQ-STANDBY-MIRROR-STALE): the first non-empty of HQ_BACKUP_PEER · user config hq.standby · the federation.yaml
 *  declaration (hq.standby in graphs/policies/hq-standby.yaml standby_order). 12-04 → 12-12 the user config had no hq.standby,
 *  so the readiness graph probed no peer (peer null · lag «?») while the shell `ready` (peer literal) saw 11817 min — the
 *  board row said «?» for eight days. The declaration is the one source (src/hq/declaration.ts); the first two stay overrides. */
export function pickStandbyPeer(env: string | undefined, userConfig: string | undefined, declared: string | null): string | null {
  for (const v of [env, userConfig, declared ?? undefined]) { const t = v?.trim(); if (t) return t; }
  return null;
}

/** Where liveStandbyPeer reads from — the defaults are the live sources; tests pass an isolated config dir / env / user config. */
export interface StandbyPeerSources {
  readonly env?: { readonly HQ_BACKUP_PEER?: string };
  readonly configDir?: string;
  readonly userConfigStandby?: () => string | undefined;
}

/** Pure: all non-empty standby candidates in priority order (env · userConfig · federation.yaml standby_order), deduplicated. */
export function pickStandbyPeers(env: string | undefined, userConfig: string | undefined, declared: readonly string[]): readonly string[] {
  const out: string[] = [];
  for (const v of [env, userConfig, ...declared]) {
    const t = v?.trim();
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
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

/** The standby peer: HQ_BACKUP_PEER (the shell's variable) · else user config hq.standby · else federation.yaml hq.standby.
 *  Lazy — an override short-circuits before the next source is loaded. */
export function liveStandbyPeer(src: StandbyPeerSources = {}): string | null {
  const env = pickStandbyPeer((src.env ?? process.env).HQ_BACKUP_PEER, undefined, null);
  if (env) return env;
  let userConfig: string | undefined;
  try {
    userConfig = src.userConfigStandby ? src.userConfigStandby() : (require('../user-config/reader.js') as typeof import('../user-config/reader.js')).getUserConfig().hq?.standby;
  } catch { userConfig = undefined; }
  const cfg = pickStandbyPeer(undefined, userConfig, null);
  if (cfg) return cfg;
  try {
    const { declaredStandby } = require('./declaration.js') as typeof import('./declaration.js');
    return pickStandbyPeer(undefined, undefined, declaredStandby(src.configDir));
  } catch { return null; }
}

/** Ordered candidates keep explicit overrides (env · user config) ahead of federation's declared standbys, excluding the HQ itself. */
function standbyCandidates(src: StandbyPeerSources = {}): string[] {
  const { readHqDeclaration, hqHostOf } = require('./declaration.js') as typeof import('./declaration.js');
  const hq = hqHostOf(readHqDeclaration(src.configDir));
  return liveStandbyPeers(src).filter(host => host !== hq);
}

/** A reachable host without a valid applied marker is not a mirror holder. */
function selectMirrorStandby(candidates: readonly string[], remote: typeof ssh): { peer: string | null; detail: string } {
  const seen: string[] = [];
  for (const host of candidates) {
    const probed = probeMirrorAppliedClassified(remote, host);
    if (probed.status === 'ok' && probed.appliedSec !== undefined) {
      seen.push(`${host}=mirror-applied`);
      return { peer: host, detail: seen.join(',') };
    }
    seen.push(`${host}=${probed.status === 'no-answer' ? 'unreachable' : 'no-applied-mirror'}`);
  }
  return { peer: null, detail: seen.join(',') || 'no-standby-declared' };
}

/** Publish one complete selection per UTC minute. A hard link is an atomic create-if-absent across processes;
 * a killed writer cannot leave a partial published record or a lock that blocks the next attempt. */
function minuteStandby(stateRoot: string, now: Date, candidates: readonly string[], remote: typeof ssh): { peer: string | null; detail: string } {
  const minute = Math.floor(now.getTime() / 60_000);
  if (!Number.isSafeInteger(minute)) return { peer: null, detail: 'selection=invalid-time' };
  const dir = join(hqStandbyHome(stateRoot), 'selection-minutes');
  const target = join(dir, `${minute}.json`);
  const read = (): { peer: string | null; detail: string } => {
    try {
      const record = JSON.parse(readFileSync(target, 'utf8')) as { minute?: unknown; peer?: unknown; detail?: unknown };
      if (record.minute === minute && (record.peer === null || (typeof record.peer === 'string' && record.peer.length > 0)) && typeof record.detail === 'string' && record.detail.length > 0) {
        return { peer: record.peer, detail: record.detail };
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

// The remote probe (verbatim from hq-survival-backup.sh ready): credentials · promote tool · promote mode.
const REMOTE_PROBE = [
  'export PATH=$HOME/.local/bin:$HOME/.local/share/elanous/bin:/opt/homebrew/bin:$PATH',
  'a=✗; [ -s ~/.gemini/antigravity-cli/antigravity-oauth-token ] && a=✓',
  'c=✗; claude auth status 2>/dev/null | grep -q "\\"loggedIn\\": true" && c=✓',
  'x=✗; codex login status >/dev/null 2>&1 && x=✓',
  't=✗; eln hq --help >/dev/null 2>&1 && [ -f ~/.elanous-hqcfg/config.json ] && [ -d ~/.elanous-hqstate-mirror ] && t=✓',
  'p=수동; h=$(eln hq promote --help 2>/dev/null); [ -n "$h" ] && p="promote·부분승격없음"; echo "$h" | grep -q -- "--partial" && p="promote --partial"',
  'echo "agy$a claude$c codex$x|$t|$p"',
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
    const n = Number(out.split(/\s+/u)[0] ?? '');
    return Number.isFinite(n) && n > 0 ? { status: 'ok', appliedSec: n } : { status: 'no-mirror' };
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
  const selected = minuteStandby(o.dryRun ? join(paths.stateRoot, 'shadow') : paths.stateRoot, now, candidates, remote);
  const activePeer = (): string | null => selected.peer;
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
    probeMirrorAppliedSec() {
      const peer = activePeer();
      if (!peer) return null;
      const probed = probeMirrorAppliedClassified(remote, peer);
      return probed.status === 'ok' ? (probed.appliedSec ?? null) : null;
    },
    probeRemote() {
      const peer = activePeer();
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
    fetchReturnDb?: (peer: string, universe: string, localDbPath: string) => boolean } = {}): HqDrillIo {
  const remote = o.ssh ?? ssh;
  const candidates = o.peer !== undefined ? (o.peer ? [o.peer] : []) : (o.peers ?? standbyCandidates(o.peerSources));
  const chosen = minuteStandby(paths.stateRoot, o.now ?? new Date(), candidates, remote);
  let detail = chosen.detail;
  const resolve = (): StandbySelection => ({ selected: chosen.peer, appliedSec: null,
    rejected: chosen.detail.split(',').flatMap(part => {
      const m = /^(.*?)=(unreachable|no-applied-mirror)$/.exec(part);
      return m ? [{ peer: m[1]!, reason: m[2] === 'unreachable' ? 'no-answer' as const : 'no-mirror' as const }] : [];
    }) });
  const fetchDb = o.fetchReturnDb ?? ((peer: string, universe: string, localDbPath: string): boolean =>
    spawnSync('rsync', ['-a', `${peer}:${universe}/return.db`, localDbPath], { timeout: 300_000 }).status === 0);
  const ledger = join(paths.ledgerDir, 'LEDGER.tsv');
  return {
    peer: chosen.peer,
    get selectionDetail() { return detail; },
    selectStandby: resolve,
    promote(selectedPeer) {
      const peer = selectedPeer === undefined ? chosen.peer : selectedPeer;
      if (!peer) return 'no usable standby peer';
      const current = selectMirrorStandby([peer], remote);
      if (!current.peer) { detail += `,recheck:${current.detail}`; return 'selected standby is no longer usable'; }
      const script = readText(paths.simScript);
      if (script === null) return `switch sim script unreadable: ${paths.simScript}`;
      const r = remote(peer, 'KEEP=1 bash -s', { input: script, timeoutMs: 900_000 });
      return `${r.stdout ?? ''}${'stderr' in r ? r.stderr ?? '' : ''}`;
    },
    back(universe, selectedPeer) {
      const peer = selectedPeer === undefined ? chosen.peer : selectedPeer;
      if (!peer || !/^\/tmp\/hqsim-[A-Za-z0-9]+$/u.test(universe)) return null;
      const local = mkdtempSync(join(tmpdir(), 'hq-drill-'));
      try {
        const b = remote(peer, `sqlite3 '${universe}/msg/messages.db' ".backup '${universe}/return.db'"`, { timeoutMs: 120_000 });
        let rows: number | null = null;
        if (b.status === 0 && fetchDb(peer, universe, join(local, 'return.db'))) {
          const { Database } = require('bun:sqlite') as typeof import('bun:sqlite');
          const db = new Database(join(local, 'return.db'), { readonly: true });
          try { rows = (db.query("select count(*) as n from msg_messages where body like '[HQ-SIM]%'").get() as { n: number }).n; } catch { rows = null; } finally { db.close(); }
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
