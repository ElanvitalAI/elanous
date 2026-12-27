#!/usr/bin/env bun
// DR-FAILOVER-DOOR (0.4.17 · P0 · owner GUARDIAN · 대표 12-16 05:2x) — the control host's one-line door to start the cloud HQ move.
//   bun src/hq/dr-failover-door.ts status   [--config-dir <dir>] [--json]
//   bun src/hq/dr-failover-door.ts start    [--dry-run | --apply] [--reason "<why>"]      apply = DR_FAILOVER_CONFIRM=TRANSFER
//   bun src/hq/dr-failover-door.ts request  --reason "<why>"     (sends the DR bot's YES/NO card · YES = the signature)
//   bun src/hq/dr-failover-door.ts tick                           (cron: a crown YES on the pending card → the same apply)
//   bun src/hq/dr-failover-door.ts watch    [--follow <min>]
//   bun src/hq/dr-failover-door.ts cancel   --reason "<why>"     (NONE decision on top · a later boot of the VM does nothing · pending card closed)
//   bun src/hq/dr-failover-door.ts liveness [--json] [--no-send]   (DR-TRIGGER-LIVENESS-DAILY · read-only · nine trigger-path rings · src/hq/dr-failover-liveness.ts)
// The crown's phone door (DR-PHONE-TRIGGER): `/hq_move` on the DR bot → src/hq/dr-bot-poller.ts → doorRequest here (a second YES applies).
// The door opens only when the HQ is down by the ladder's rule (lease renewal stale ∧ nexus not 200 ∧ no ping), no hold file, and the
// cloud VM is stopped. Apply = one signed-listener decision file (B_CLOUD · fence = the lease holder ⊕ generation) ⊕ start of that VM with
// the start-only SA ⊕ door/DR ledger rows ⊕ one DR telegram line. The VM's startup-script pulls the decision and runs the move.
// Policy: graphs/policies/hq-dr-failover-door.yaml (one reader) · thresholds and paths: graphs/policies/hq-dr-ladder.yaml.
// ⛔ No shadow mode · no secret printed (tokens stay in the config file) · no host name literal (target = ladder policy · HQ = lease holder).
import { isStatusJson, spawnTailnetStatus } from '../kit/tailnet-status.js';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { Database } from 'bun:sqlite';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync, linkSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { DR_LADDER_POLICY, kst, loadDrLadderPolicy, telegramSender, type DrDecisionFile, type DrLadderPolicy } from './dr-ladder.js';
import { drLivenessMain, reportPolicyFailure, type GetMe } from './dr-failover-liveness.js';

export const GOLDEN_POLICY_PATH = resolve(import.meta.dir, '../../graphs/policies/guardian-daily-golden.yaml');
export const BACKUP_POLICY_PATH = resolve(import.meta.dir, '../../graphs/policies/hq-backup-chain.yaml');
export const DR_DOOR_POLICY = resolve(import.meta.dir, '../../graphs/policies/hq-dr-failover-door.yaml');
const GOLDEN_POLICY = GOLDEN_POLICY_PATH;
const BACKUP_POLICY = BACKUP_POLICY_PATH;

export interface DoorPolicy {
  vm: { project: string; zone: string; gcloudConfig: string };
  confirm: { env: string; value: string };
  decisionFreshMin: number;
  requestTtlMin: number;
  lockWaitMs: number;
  startRetrySec: number;
  hqPingAttempts: number;
  cardCommand: string[];
  files: { doorLedger: string; request: string; crownAnswers: string };
  phone: { channel: string; command: string; menuTtlMin: number; expectedGap: string; files: { offset: string; menu: string; ledger: string } };
  liveness: { ladderMaxAgeMin: number; pollerUnit: string; goldenMaxAgeH: number; credUri: string; credMaxAgeMin: number; standbyViewMaxMin: number; alertOnUnmeasured: boolean };
}

const need = (v: unknown, w: string): string => { if (typeof v !== 'string' || !v) throw new Error(`hq-dr-failover-door: ${w} must be a string`); return v; };
const needNum = (v: unknown, w: string): number => { if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`hq-dr-failover-door: ${w} must be a positive number`); return v; };
const map = (v: unknown, w: string): Record<string, unknown> => { if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`hq-dr-failover-door: ${w} must be a map`); return v as Record<string, unknown>; };

/** One reader of graphs/policies/hq-dr-failover-door.yaml — fail closed (a guessed zone or token is worse than none). */
const readUtf8 = (path: string): string => readFileSync(path, 'utf8');

export function loadDoorPolicy(path = DR_DOOR_POLICY, read: (path: string) => string = readUtf8): DoorPolicy {
  const d = map(parse(read(path)), 'root');
  const vm = map(d.vm, 'vm'); const c = map(d.confirm, 'confirm'); const pr = map(d.probe, 'probe'); const dec = map(d.decision, 'decision'); const rq = map(d.request, 'request'); const f = map(d.files, 'files');
  const ph = map(d.phone, 'phone'); const phf = map(ph.files, 'phone.files'); const lv = map(d.liveness, 'liveness');
  const card = rq.card_command;
  if (!Array.isArray(card) || !card.length || !card.every((x) => typeof x === 'string' && x)) throw new Error('hq-dr-failover-door: request.card_command must be a non-empty argv list');
  return {
    vm: { project: need(vm.project, 'vm.project'), zone: need(vm.zone, 'vm.zone'), gcloudConfig: need(vm.gcloud_config, 'vm.gcloud_config') },
    confirm: { env: need(c.env, 'confirm.env'), value: need(c.value, 'confirm.value') },
    decisionFreshMin: needNum(dec.fresh_min, 'decision.fresh_min'),
    requestTtlMin: needNum(rq.ttl_min, 'request.ttl_min'),
    startRetrySec: Math.max(1, Math.min(Math.floor(needNum(dec.retry_sec, 'decision.retry_sec')), needNum(dec.fresh_min, 'decision.fresh_min') * 60)),
    lockWaitMs: needNum(map(d.lock, 'lock').wait_ms, 'lock.wait_ms'),
    hqPingAttempts: Math.max(1, Math.floor(needNum(pr.hq_ping_attempts, 'probe.hq_ping_attempts'))),
    cardCommand: card as string[],
    files: { doorLedger: need(f.door_ledger, 'files.door_ledger'), request: need(f.request, 'files.request'), crownAnswers: need(f.crown_answers, 'files.crown_answers') },
    phone: { channel: need(ph.channel, 'phone.channel'), command: need(ph.command, 'phone.command'), menuTtlMin: needNum(ph.menu_ttl_min, 'phone.menu_ttl_min'),
      expectedGap: need(ph.expected_gap, 'phone.expected_gap'),
      files: { offset: need(phf.offset, 'phone.files.offset'), menu: need(phf.menu, 'phone.files.menu'), ledger: need(phf.ledger, 'phone.files.ledger') } },
    liveness: { ladderMaxAgeMin: needNum(lv.ladder_max_age_min, 'liveness.ladder_max_age_min'), pollerUnit: need(lv.poller_unit, 'liveness.poller_unit'),
      goldenMaxAgeH: needNum(lv.golden_max_age_h, 'liveness.golden_max_age_h'), credUri: need(lv.cred_uri, 'liveness.cred_uri'),
      credMaxAgeMin: needNum(lv.cred_max_age_min, 'liveness.cred_max_age_min'), standbyViewMaxMin: needNum(lv.standby_view_max_min, 'liveness.standby_view_max_min'),
      alertOnUnmeasured: lv.alert_on_unmeasured !== false },
  };
}

// ── ports ────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface RunResult { status: number; stdout: string; stderr: string }
export interface DoorPorts {
  now(): number;                                                    // epoch seconds
  run(cmd: string, args: readonly string[], env?: Record<string, string>): RunResult;
  home: string;
  env: Record<string, string | undefined>;
  getMe?: GetMe;
  send(text: string): Promise<{ sent: boolean; messageId?: number; why?: string }>;     // the DR telegram channel
  readText(path: string): string;                                   // every file read of the door (throws when missing) — tests count them
  suffix?(): string;                                                // the random part of a set-aside name (a test forces the same one twice)
}

export const homeIn = (home: string, rel: string): string => isAbsolute(rel) ? rel : rel.startsWith('~/') ? join(home, rel.slice(2)) : join(home, rel);

// ── observation ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface DoorObservation {
  at: number;
  tailnet: boolean;
  lease: { holder: string; generation: number | null; renewAgeSec: number | null } | null;
  hq: { host: string; health: boolean | null; ping: boolean | null };
  standby: { host: string; ping: boolean | null };
  target: string;
  vm: { status: string | null; why?: string };
  hold: boolean;
  latest: { id: string; scenario: string; approval: string; target: string; ageMin: number; fence?: { demote: string; generation: number } | null;
    universe?: string; source?: string; dryRun?: boolean } | null;
}

function gcloudEnv(ports: DoorPorts, dp: DoorPolicy): Record<string, string> {
  return { CLOUDSDK_CONFIG: homeIn(ports.home, dp.vm.gcloudConfig), CLOUDSDK_CORE_DISABLE_PROMPTS: '1' };
}

export function newestDecision(dir: string, nowSec: number, read: (path: string) => string = readUtf8): DoorObservation['latest'] {
  const unreadable = { id: '?', scenario: 'unreadable', approval: '?', target: '?', ageMin: Infinity };
  let files: string[] = [];
  try { files = readdirSync(dir).filter((f) => f.endsWith('.json')); } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? null : unreadable;
  }
  let best: { f: string; m: number } | null = null;
  for (const f of files) { try { const m = statSync(join(dir, f)).mtimeMs; if (!best || m > best.m) best = { f, m }; } catch { return unreadable; } }
  if (!best) return null;
  const mtimeAgeMin = Math.max(0, Math.round((nowSec * 1000 - best.m) / 60_000));
  try {
    const d = JSON.parse(read(join(dir, best.f))) as Partial<DrDecisionFile>;
    if (!d.decision_id || !d.scenario || !d.approval?.state || !d.target) return unreadable;
    const fence = d.fence && typeof d.fence.demote === 'string' && typeof d.fence.lease_generation === 'number' ? { demote: d.fence.demote, generation: d.fence.lease_generation } : null;
    // Age = the older of the file's mtime (what the VM's verify uses) and its own decided time (an unreadable time = too old to reuse).
    const decided = kstSec(d.decided_kst);
    const ageMin = decided === null ? Number.POSITIVE_INFINITY : Math.max(mtimeAgeMin, Math.round((nowSec - decided) / 60));
    return { id: String(d.decision_id ?? best.f.replace(/\.json$/, '')), scenario: String(d.scenario ?? '?'), approval: String(d.approval?.state ?? '?'), fence,
      target: String(d.target ?? '?'), ageMin, universe: typeof d.universe === 'string' ? d.universe : undefined, source: typeof d.source === 'string' ? d.source : undefined,
      dryRun: typeof d.dry_run === 'boolean' ? d.dry_run : undefined };
  } catch { return { id: best.f.replace(/\.json$/, ''), scenario: 'unreadable', approval: '?', target: '?', ageMin: mtimeAgeMin }; }
}

/** curl's answer → true (200) · false (measured: an HTTP answer that is not 200 · refused · timed out) · null (not measured: the tool
 *  failed — missing · DNS · TLS setup). Exit codes: 7 refused · 28 timeout · 52 empty reply · 56 receive error = the host side answered badly. */
export function healthWord(r: RunResult): boolean | null {
  const code = r.stdout.trim();
  if (r.status === 0) return code === '200' ? true : /^[1-5]\d\d$/.test(code) ? false : null;
  return [7, 28, 52, 56].includes(r.status) ? false : null;
}

/** Live probes from the control host only: its lease file · tailscale ping · the holder's nexus health · the VM state (start-only SA). */
export function observeDoor(ports: DoorPorts, lp: DrLadderPolicy, dp: DoorPolicy, standby: string): DoorObservation {
  const at = ports.now();
  const t = lp.hq.probeTimeoutSec;
  let tailnet = false; let suffix = '';
  try {
    const s = JSON.parse(ports.run('tailscale', ['status', '--json']).stdout || '{}') as { BackendState?: string; MagicDNSSuffix?: string };
    tailnet = s.BackendState === 'Running'; suffix = s.MagicDNSSuffix ?? '';
  } catch { tailnet = false; }
  const ping = (host: string, attempts = 1): boolean | null => {
    if (!host || !tailnet) return null;
    // «No answer» needs every attempt to be a MEASURED no-reply (timeout) — one lost packet never opens the door, and a probe tool
    // error (not installed · daemon down · unknown host) is «not measured» (null), never death.
    let measuredNoReply = 0;
    for (let i = 0; i < attempts; i++) {
      const r = ports.run('tailscale', ['ping', '-c', '1', '--timeout', `${t}s`, host]);
      if (r.status === 0 && /\bpong\b/.test(r.stdout)) return true;
      if (/\b(timeout|timed out|no reply)\b/i.test(`${r.stdout}\n${r.stderr}`)) measuredNoReply++;
    }
    return measuredNoReply === attempts ? false : null;
  };
  let leaseFile: { holder?: string; generation?: number; renewedAt?: number } = {};
  try { leaseFile = JSON.parse(ports.readText(homeIn(ports.home, lp.paths.lease))); } catch { leaseFile = {}; }
  const host = leaseFile.holder ?? '';
  const health = !host || !suffix ? null : healthWord(ports.run('curl', ['-s', '-o', '/dev/null', '-m', String(t), '-w', '%{http_code}', `https://${host}.${suffix}:${lp.hq.healthPort}${lp.hq.healthPath}`]));
  const target = lp.promotion.cloudTarget;
  const d = ports.run('gcloud', ['compute', 'instances', 'describe', target, '--zone', dp.vm.zone, '--project', dp.vm.project, '--format=value(status)'], gcloudEnv(ports, dp));
  const vm = d.status === 0 && d.stdout.trim() ? { status: d.stdout.trim() } : { status: null, why: (d.stderr.trim().split('\n').pop() ?? '').slice(0, 160) || `rc ${d.status}` };
  return {
    at, tailnet,
    lease: leaseFile.holder ? { holder: leaseFile.holder, generation: Number.isInteger(leaseFile.generation) && (leaseFile.generation as number) > 0 ? leaseFile.generation as number : null,
      renewAgeSec: typeof leaseFile.renewedAt === 'number' ? Math.max(0, at - leaseFile.renewedAt) : null } : null,
    hq: { host, health, ping: ping(host, dp.hqPingAttempts) },
    standby: { host: standby, ping: ping(standby) },
    target, vm,
    hold: existsSync(homeIn(ports.home, lp.paths.hold)),
    latest: newestDecision(homeIn(ports.home, lp.paths.decisionsDir), at, (path) => ports.readText(path)),
  };
}

// ── judgement (pure) ─────────────────────────────────────────────────────────────────────────────────────────────────────

export interface Guard { id: string; ok: boolean; text: string }
export interface DoorJudgement { open: boolean; guards: Guard[]; reuse: string | null }

const word = (b: boolean | null) => b === true ? '✓' : b === false ? '✗' : '?';

/** The door opens only on the ladder's DOWN (renewal stale ∧ nexus not 200) with no answering ping, no hold, and a stopped VM.
 *  Fail closed: an unmeasured probe (no renewal time · nexus or ping not measured) is never evidence of death. */
export function judgeDoor(o: DoorObservation, lp: DrLadderPolicy, dp: DoorPolicy): DoorJudgement {
  const age = o.lease?.renewAgeSec ?? null;
  const stale = age !== null && age > lp.hq.renewStaleSec;
  const guards: Guard[] = [
    { id: 'control-tailnet', ok: o.tailnet, text: o.tailnet ? 'control host on the tailnet' : 'control host is off the tailnet — it cannot judge the HQ' },
    { id: 'lease', ok: !!o.lease && o.lease.generation !== null,
      text: !o.lease ? 'lease file unreadable on the control host' : o.lease.generation === null ? `lease holder ${o.lease.holder} · generation missing or invalid — no fence, no move`
        : `lease holder ${o.lease.holder} · generation ${o.lease.generation}` },
    { id: 'hq-down', ok: !!o.lease && stale && o.hq.health === false && o.hq.ping === false,
      text: `HQ ${o.hq.host || '?'} · lease renewal ${age === null ? 'unknown' : `${Math.round(age / 60)}m ago`} (stale > ${Math.round(lp.hq.renewStaleSec / 60)}m: ${stale ? 'yes' : 'no'}) · nexus ${word(o.hq.health)} · ping ${word(o.hq.ping)} (${dp.hqPingAttempts} tries)`
        + (age === null || o.hq.health === null || o.hq.ping === null ? ' — not measured: no move on missing evidence'
          : !stale || o.hq.health === true || o.hq.ping === true ? ' — the HQ still answers or writes: fix it, do not move (no two HQs)' : '') },
    { id: 'no-hold', ok: !o.hold, text: o.hold ? `hold file present (${lp.paths.hold}) — a NO or an OP hold vetoes the move` : 'no hold file' },
    { id: 'vm-stopped', ok: o.vm.status === 'TERMINATED' || o.vm.status === 'STOPPED',
      text: o.vm.status === null ? `cloud VM ${o.target} state unreadable (${o.vm.why ?? '?'}) — project ${dp.vm.project} · zone ${dp.vm.zone}`
        : o.vm.status === 'RUNNING' ? `cloud VM ${o.target} is RUNNING — a move may be under way or it is the HQ already (watch it, do not restart)`
          : `cloud VM ${o.target} ${o.vm.status}` },
  ];
  const l = o.latest;
  if (l?.scenario === 'unreadable') guards.push({ id: 'decision-readable', ok: false, text: 'Cannot verify the latest decision. Inspect the decision directory.' });
  // Reuse only a decision the VM would still admit for THIS lease: same target · approved · fresh · fence = the current holder ⊕ generation.
  const reuse = l && l.scenario === 'B_CLOUD' && (l.approval === 'yes' || l.approval === 'auto') && l.target === o.target && l.ageMin < dp.decisionFreshMin
    && !!o.lease && l.fence?.demote === o.lease.holder && l.fence?.generation === o.lease.generation
    // …and what the VM entry admits on apply: a live ops decision that is not a dry run.
    && l.universe === 'ops' && l.source === 'live' && l.dryRun === false ? l.id : null;
  return { open: guards.every((g) => g.ok), guards, reuse };
}

export function buildDecision(o: DoorObservation, lp: DrLadderPolicy, input: { id: string; nowSec: number; cardId: string; reason: string; controlHost: string }): DrDecisionFile {
  if (!o.lease || o.lease.generation === null) throw new Error('no lease generation — no fence');
  const sb = o.standby.ping === true ? 'up' : o.standby.ping === false ? 'down' : 'unknown';
  return {
    decision_id: input.id, source: 'live', universe: 'ops', scenario: 'B_CLOUD',
    probes: { [o.lease.holder]: 'down', ...(o.standby.host ? { [o.standby.host]: sb } : {}), [input.controlHost]: 'up' },
    consecutive: 0, first_seen_kst: kst(input.nowSec).full, decided_kst: kst(input.nowSec).full, deadline_kst: kst(input.nowSec + lp.ladder.deadlineMin * 60).full,
    target: o.target, approval: { required: true, by: 'CROWN', card_id: input.cardId, state: 'yes' }, dry_run: false, reason: input.reason,
    fence: { demote: o.lease.holder, lease_generation: o.lease.generation as number },
    incident_id: `INC-DOOR-${input.id.replace(/^DEC-/, '')}`, control_host: input.controlHost,
  };
}

// ── actions ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface Ctx { ports: DoorPorts; lp: DrLadderPolicy; dp: DoorPolicy; controlHost: string; standby: string; out: (line: string) => void }

const stateFile = (c: Ctx, rel: string) => join(homeIn(c.ports.home, c.lp.paths.stateDir), rel);

function ledger(c: Ctx, row: Record<string, unknown>): void {
  const dir = homeIn(c.ports.home, c.lp.paths.stateDir);
  mkdirSync(dir, { recursive: true });
  const at = kst(c.ports.now()).full;
  const files = [c.dp.files.doorLedger, 'ledger.jsonl'];
  const append = (file: string, data: Record<string, unknown>) =>
    appendFileSync(join(dir, file), JSON.stringify({ at, source: 'live', runner: 'failover-door', ...data }) + '\n');
  for (const file of files) {
    try { append(file, row); } catch {
      const failure = { action: 'ledger-failed', file, attempted: row.action, decision: row.decision };
      c.out(JSON.stringify(failure));
      try { append(files.find(f => f !== file)!, failure); } catch { /* stdout remains available */ }
      throw new LedgerFailure();
    }
  }
}

class LedgerFailure extends Error {}

function lastAction(c: Ctx, decision?: string) {
  const path = stateFile(c, c.dp.files.doorLedger);
  if (!existsSync(path)) return;
  const lines = c.ports.readText(path).trim().split('\n');
  for (const line of lines.reverse()) {
    if (!line) continue;
    const row = JSON.parse(line) as { action: string; at: string; decision?: string };
    if (!decision || (row.decision === decision && ['starting', 'started', 'start-failed'].includes(row.action))) return row;
  }
}

function history(c: Ctx) {
  try { return lastAction(c)?.action ?? 'none'; } catch { return 'unreadable'; }
}

function writeAtomic(path: string, body: string): void {
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, body, { mode: 0o600 });
  renameSync(tmp, path);
}

export function printObservation(c: Ctx, o: DoorObservation, j: DoorJudgement): void {
  c.out(`hq-failover · ${kst(o.at).full} · control ${c.controlHost} · target ${o.target}`);
  for (const g of j.guards) c.out(`  ${g.ok ? 'OK  ' : 'STOP'} ${g.id.padEnd(15)} ${g.text}`);
  c.out(`  ·    standby         ${o.standby.host || 'unconfigured'} ping ${word(o.standby.ping)}`);
  c.out(`  ·    newest decision ${o.latest ? `${o.latest.id} ${o.latest.scenario} approval ${o.latest.approval} → ${o.latest.target} (${o.latest.ageMin}m ago)` : 'none'}`);
}

/** `planned` (DR-PHONE-TRIGGER): the crown asked for a move while the HQ is healthy. Only a crown card YES carries it (a typed apply never
 *  does): the hq-down guard is waived and recorded, every other guard still holds, and the decision's reason/incident say PLANNED. */
export interface StartOptions { apply: boolean; viaCard?: { id: string; holder: string; generation: number; target: string; planned?: boolean }; reason: string }

/** Waive only the hq-down guard for a crown-planned move (the other guards and the card-match guard still decide). */
export function waiveHqDownForPlanned(j: DoorJudgement): DoorJudgement {
  const guards = j.guards.map((g) => g.id === 'hq-down' ? { id: 'hq-down', ok: true, text: `PLANNED by the crown (double YES) — HQ health waived · measured: ${g.text}` } : g);
  return { ...j, guards, open: guards.every((g) => g.ok) };
}

/** dry-run (default) → the plan of the real apply · apply → decision ⊕ VM start ⊕ ledgers ⊕ telegram. rc 0 ok · 3 refused · 1 failed. */
export async function doorStart(c: Ctx, o: DoorObservation, opts: StartOptions): Promise<{ rc: number; decision?: string }> {
  // The typed signature is checked before anything is read or written (a crown YES on the DR card is the other signature).
  if (opts.apply && !opts.viaCard && c.ports.env[c.dp.confirm.env] !== c.dp.confirm.value) {
    c.out(`apply refused: ${c.dp.confirm.env}=${c.dp.confirm.value} is required (nothing was written, no VM was touched)`);
    return { rc: 3 };
  }
  let j = judgeDoor(o, c.lp, c.dp);
  if (opts.viaCard?.planned) j = waiveHqDownForPlanned(j);
  // A crown YES approves the move the card showed (holder ⊕ generation ⊕ target) — anything else needs a new card.
  if (opts.viaCard) {
    const v = opts.viaCard;
    const same = o.lease?.holder === v.holder && o.lease?.generation === v.generation && o.target === v.target;
    j.guards.push({ id: 'card-matches', ok: same, text: same ? `card ${v.id} approved this fence (${v.holder} gen ${v.generation} → ${v.target})`
      : `card ${v.id} approved ${v.holder} gen ${v.generation} → ${v.target} but now ${o.lease?.holder ?? '?'} gen ${o.lease?.generation ?? '?'} → ${o.target} — a new card is needed` });
    j.open = j.open && same;
  }
  printObservation(c, o, j);
  const id = j.reuse ?? `DEC-${kst(o.at).compact}`;
  const cardId = opts.viaCard ? `tg-dr:${opts.viaCard.id}` : `cli:${c.controlHost}`;
  const plan = [
    j.reuse ? `reuse decision ${j.reuse} (B_CLOUD · fresh < ${c.dp.decisionFreshMin}m — never two decisions for one move)`
      : `write decision ${id}: B_CLOUD → ${o.target} · fence demote ${o.lease?.holder ?? '?'} generation ${o.lease?.generation ?? '?'} · approval CROWN ${cardId}`,
    `start ${o.target} (project ${c.dp.vm.project} · zone ${c.dp.vm.zone}) with the start-only SA`,
    `${o.target} startup-script pulls the newest signed decision → dr-promote --decision --apply (restore chain → lease → services → edge)`,
    'progress: hq-failover watch --follow 30 · DR telegram channel',
  ];
  if (!opts.apply) {
    for (const p of plan) c.out(`  ${j.open ? 'PLAN' : 'WOULD'} ${p}`);
    c.out(j.open ? `dry-run: the door is OPEN — apply with ${c.dp.confirm.env}=${c.dp.confirm.value} … start --apply (or a YES on \`request\`)`
      : `dry-run: the door is CLOSED (${j.guards.filter((g) => !g.ok).map((g) => g.id).join(', ')}) — apply would be refused`);
    // Never publish a rehearsal to the VM's decision listener.
    const preview = { action: 'dry-run', dry_run: true, open: j.open, target: o.target, guards: j.guards, plan };
    writeAtomic(stateFile(c, 'failover-preview.json'), JSON.stringify({ at: o.at, ...preview }) + '\n');
    const tg = await c.ports.send(`Dry run · cloud HQ move ${j.open ? 'OPEN' : 'CLOSED'} · ${o.target} · no VM start requested`);
    ledger(c, { ...preview, telegram: tg.sent });
    c.out(`  telegram ${tg.sent ? 'sent' : 'not sent'}`);
    return { rc: j.open ? 0 : 3 };
  }
  if (!j.open) {
    const stops = j.guards.filter((g) => !g.ok).map((g) => g.id).join(', ');
    c.out(`apply refused: ${stops}`);
    ledger(c, { action: 'refused', by: cardId, stops, reason: opts.reason });
    if (opts.viaCard) await c.ports.send(`⛔ Cloud move NOT started (${opts.viaCard.id}) — ${stops}. Run \`hq-failover status\` on the control host.`);
    return { rc: 3 };
  }
  // The async API can still report TERMINATED when another caller acquires the lock.
  if (j.reuse) {
    let previous;
    try { previous = lastAction(c, id); } catch { c.out('STOP cannot verify prior starts'); return { rc: 3 }; }
    if (previous && previous.action !== 'start-failed' && o.at - (kstSec(previous.at) ?? o.at) < c.dp.startRetrySec) {
      c.out(`busy: start already requested for ${id} — check hq-failover watch`);
      return { rc: 4 };
    }
  }
  ledger(c, { action: 'starting', decision: id, target: o.target, by: cardId, reused: !!j.reuse, fence: { generation: o.lease?.generation } });
  if (!j.reuse) {
    const dir = homeIn(c.ports.home, c.lp.paths.decisionsDir);
    mkdirSync(dir, { recursive: true });
    const file = buildDecision(o, c.lp, { id, nowSec: o.at, cardId, reason: opts.viaCard?.planned ? `PLANNED (HQ healthy · crown double YES) · ${opts.reason}` : opts.reason, controlHost: c.controlHost });
    if (opts.viaCard?.planned) file.incident_id = file.incident_id.replace(/^INC-DOOR-/, 'INC-DOOR-PLANNED-');
    writeAtomic(join(dir, `${id}.json`), `${JSON.stringify(file, null, 1)}\n`);
    c.out(`  DONE wrote ${join(c.lp.paths.decisionsDir, `${id}.json`)}`);
  }
  const s = c.ports.run('gcloud', ['compute', 'instances', 'start', o.target, '--zone', c.dp.vm.zone, '--project', c.dp.vm.project, '--async', '--quiet'], gcloudEnv(c.ports, c.dp));
  const started = s.status === 0;
  c.out(started ? `  DONE start requested for ${o.target}` : `  FAIL start ${o.target}: ${(s.stderr.trim().split('\n').pop() ?? '').slice(0, 200)}`);
  const tg = await c.ports.send(started
    ? `▶️ Cloud HQ move started · ${id} · ${o.target} booting · fence ${o.lease?.holder} gen ${o.lease?.generation} · by ${cardId} · watch: hq-failover watch`
    : `🚨 Cloud HQ move: decision ${id} written but ${o.target} did not start — run hq-failover start --apply again or start it from the console`);
  ledger(c, { action: started ? 'started' : 'start-failed', decision: id, telegram: tg.sent, reused: !!j.reuse, planned: !!opts.viaCard?.planned, target: o.target, by: cardId, fence: { demote: o.lease?.holder, generation: o.lease?.generation }, reason: opts.reason });
  if (!tg.sent) c.out(`  note telegram not sent (${tg.why ?? '?'})`);
  return { rc: started ? 0 : 1, decision: id };
}

export interface DoorRequest { id: string; createdAt: number; expiresAt: number; reason: string; holder: string; generation: number; target: string; planned?: boolean; by?: string }

/** One door action at a time on the control host (start · request · tick · cancel). The lock is an OS file lock — SQLite
 *  `BEGIN EXCLUSIVE` on stateDir/failover-door.lock.db with a short busy_timeout (policy lock.wait_ms) — held for the whole action. The kernel drops it when
 *  the holder exits or crashes, so there is no stale-lock reclaim and the lock file is never moved or deleted (no rename/unlink
 *  window for a second holder · review r4). A held lock answers «busy» (rc 4) and does nothing; the owner note beside it is
 *  informational only. */
export async function withDoorLock(c: Ctx, what: string, fn: () => Promise<number>): Promise<number> {
  const dir = homeIn(c.ports.home, c.lp.paths.stateDir);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'failover-door.lock.db');
  const note = join(dir, 'failover-door.lock.owner');
  const db = new Database(path, { create: true });
  try {
    // DR-PHONE-TRIGGER (two [실제 이전] at once · pregate 48061): with busy_timeout 0, contenders that open the lock file together can
    // refuse each other's lock upgrade — every one answers «busy» and nothing moves. A short wait lets SQLite settle that contention;
    // a real holder (an action lasts seconds) still answers busy after lock.wait_ms.
    db.exec(`PRAGMA busy_timeout = ${Math.floor(c.dp.lockWaitMs)}`);
    try { db.exec('BEGIN EXCLUSIVE'); } catch (e) {
      if (!/SQLITE_BUSY|database is locked/i.test(`${(e as { code?: string }).code ?? ''} ${(e as Error).message ?? ''}`)) throw e;
      let owner = '';
      try { owner = c.ports.readText(note).trim(); } catch { owner = ''; }
      c.out(`busy: another door action holds ${join(c.lp.paths.stateDir, 'failover-door.lock.db')}${owner ? ` (${owner})` : ''} — nothing done`);
      return 4;
    }
    // Transition guard (review r5): a pre-OS-lock build kept its lock as stateDir/failover-door.lock. If that file exists, an old
    // process may still be inside an action — fail closed (busy · nothing done · the file is never deleted here).
    if (existsSync(join(dir, 'failover-door.lock'))) {
      c.out(`busy: legacy lock present (${join(c.lp.paths.stateDir, 'failover-door.lock')}) — an older door build may be acting · nothing done · remove it only when no old door process runs`);
      return 4;
    }
    try { writeFileSync(note, `${what} pid ${process.pid} on ${hostname()} since ${kst(c.ports.now()).full}\n`); } catch { /* the note is informational */ }
    try { return await fn(); } catch (e) {
      if (!(e instanceof LedgerFailure)) throw e;
      await c.ports.send('Cloud HQ ledger write failed. Check the VM and both ledgers before retrying.');
      return 1;
    } finally { try { db.exec('COMMIT'); } catch { /* closing releases it too */ } }
  } finally { db.close(); }
}

export function readRequest(c: Ctx): DoorRequest | null {
  try {
    const r: unknown = JSON.parse(c.ports.readText(stateFile(c, c.dp.files.request)));
    if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
    const v = r as Record<string, unknown>;
    if (!['id', 'reason', 'holder', 'target'].every((key) => typeof v[key] === 'string') || !v.id || !v.holder || !v.target
      || !['createdAt', 'expiresAt', 'generation'].every((key) => typeof v[key] === 'number' && Number.isFinite(v[key]))
      || !Number.isInteger(v.generation) || (v.generation as number) <= 0 || (v.expiresAt as number) <= (v.createdAt as number)
      || (v.planned !== undefined && typeof v.planned !== 'boolean') || (v.by !== undefined && typeof v.by !== 'string')) return null;
    return v as unknown as DoorRequest;
  } catch { return null; }
}
/** COREFIX-51918: an unreadable request file is evidence. It moves to a name no other file has: the name is taken first (create-only), and
 *  only then does the file move onto it. A name that is already used costs one more try, never the earlier file. Null = it did not move. */
function setAsideRequest(c: Ctx): string | null {
  const suffix = c.ports.suffix ?? (() => randomBytes(3).toString('hex'));
  for (let left = 5; left > 0; left--) { // not-policy: tries of a random name, not a wait
    const aside = `failover-request.unreadable-${kst(c.ports.now()).compact}-${suffix()}.json`;
    const to = stateFile(c, aside);
    try { closeSync(openSync(to, 'wx', 0o600)); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue; return null; }
    try { renameSync(stateFile(c, c.dp.files.request), to); return aside; } catch {
      try { unlinkSync(to); } catch { /* an empty name is no evidence */ }
      return null;
    }
  }
  return null;
}
function archiveRequest(c: Ctx, r: DoorRequest, outcome: string): void {
  try { renameSync(stateFile(c, c.dp.files.request), stateFile(c, `failover-request.${r.id}.${outcome}.json`)); } catch { /* already gone */ }
}

/** «YYYY-MM-DD HH:MM:SS KST» (the DR bot poller's clock) → epoch seconds · anything else → null. */
export function kstSec(at: unknown): number | null {
  const m = typeof at === 'string' ? /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) KST$/.exec(at) : null;
  if (!m) return null;
  const t = Date.parse(`${m[1]}T${m[2]}+09:00`);
  return Number.isFinite(t) ? Math.floor(t / 1000) : null;
}

/** The crown's last answer to one card from the DR bot poller's record (sim answers never count). With `untilSec`, only answers
 *  stamped at or before it count (a YES after the request expired never starts a move · an unreadable stamp is no answer). */
export function crownAnswer(lines: string, id: string, untilSec?: number): 'yes' | 'no' | null {
  let ans: 'yes' | 'no' | null = null;
  for (const line of lines.split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as { event?: string; id?: string; answer?: string; sim?: boolean; at?: string };
      if (r.event !== 'crown-answer' || r.id !== id || r.sim === true || (r.answer !== 'yes' && r.answer !== 'no')) continue;
      if (untilSec !== undefined) { const at = kstSec(r.at); if (at === null || at > untilSec) continue; }
      ans = r.answer;
    } catch { /* a torn line is not an answer */ }
  }
  return ans;
}

/** Send the DR bot's YES/NO card for a cloud move (the door must be open) and park a request the tick consumes.
 *  `planned` (the crown's phone menu only): the door may be CLOSED by hq-down alone — every other guard must hold, a reason is
 *  required, and the card says PLANNED; its YES is the second confirmation (the menu button was the first). */
export async function doorRequest(c: Ctx, o: DoorObservation, reason: string, opts: { planned?: boolean; by?: string } = {}): Promise<number> {
  const measured = judgeDoor(o, c.lp, c.dp);
  // A planned request is only for a healthy HQ: when the door is OPEN by the ladder rule, it is the ordinary request.
  // …and only when hq-down is a STOP (another STOP — hold · VM running · lease — refuses as usual, never «a reason is needed»).
  const planned = !!opts.planned && !measured.open && measured.guards.some((g) => g.id === 'hq-down' && !g.ok);
  const j = planned ? waiveHqDownForPlanned(measured) : measured;
  printObservation(c, o, j);
  if (planned && j.open && !reason.trim()) { c.out('request refused: a planned move needs a one-line reason — no card sent'); return 3; }
  if (!j.open) { c.out(`request refused: ${j.guards.filter((g) => !g.ok).map((g) => g.id).join(', ')} — no card sent`); return 3; }
  const pending = readRequest(c);
  if (pending && pending.expiresAt > o.at) { c.out(`request refused: ${pending.id} is still pending (expires ${kst(pending.expiresAt).hm})`); return 3; }
  // COREFIX-51918: «not readable» is not «no request». The file there is set aside before a new one is written over it.
  if (!pending && existsSync(stateFile(c, c.dp.files.request))) {
    const aside = setAsideRequest(c);
    ledger(c, { action: 'request-unreadable', setAside: aside });
    if (!aside) { c.out(`request refused: ${c.dp.files.request} is unreadable and could not be set aside — no card sent`); return 3; }
    c.out(`an unreadable request was set aside as ${aside}`);
  }
  const id = `FOV-${kst(o.at).compact}-${randomBytes(3).toString('hex')}`;   // unique per request: an old card's YES never matches a new one
  const req: DoorRequest = { id, createdAt: o.at, expiresAt: o.at + c.dp.requestTtlMin * 60, reason, holder: o.lease!.holder, generation: o.lease!.generation as number, target: o.target,
    ...(planned ? { planned: true } : {}), ...(opts.by ? { by: opts.by } : {}) };
  const age = o.lease?.renewAgeSec === null || o.lease?.renewAgeSec === undefined ? 'never' : `${Math.round(o.lease.renewAgeSec / 60)}m ago`;
  const text = planned
    ? `📋 PLANNED cloud HQ move? · ${id}\nHQ ${req.holder} is HEALTHY (lease renewal ${age} · nexus ${word(o.hq.health)} · ping ${word(o.hq.ping)}) — this moves it anyway on your word\n`
      + `YES = start ${o.target} + B_CLOUD decision (fence ${req.holder} gen ${req.generation} · the old HQ is fenced by the lease) · NO = hold · no answer in ${c.dp.requestTtlMin} min = expires, nothing moves\nReason: ${reason}`
    : `🚨 Start the cloud HQ move? · ${id}\nHQ ${req.holder} down (lease renewal ${age} · nexus ${word(o.hq.health)} · ping ${word(o.hq.ping)}) · standby ${o.standby.host || '?'} ping ${word(o.standby.ping)}\n`
    + `YES = start ${o.target} + B_CLOUD decision (fence ${req.holder} gen ${req.generation}) · NO = hold · no answer in ${c.dp.requestTtlMin} min = expires, nothing moves\nReason: ${reason}`;
  mkdirSync(homeIn(c.ports.home, c.lp.paths.stateDir), { recursive: true });
  writeAtomic(stateFile(c, c.dp.files.request), `${JSON.stringify(req)}\n`);
  const [cmd, ...rest] = c.dp.cardCommand.map((x) => x.startsWith('~/') ? homeIn(c.ports.home, x) : x);
  const r = c.ports.run(cmd!, [...rest, '--id', id, '--text', text]);
  let sent = false;
  try { sent = (JSON.parse(r.stdout.trim().split('\n').pop() || '{}') as { ok?: boolean }).ok === true; } catch { sent = false; }
  try {
    ledger(c, { action: sent ? 'card-sent' : 'card-failed', request: id, target: o.target, fence: { demote: req.holder, generation: req.generation }, reason, planned, ...(opts.by ? { by: opts.by } : {}) });
  } catch (e) {
    if (!(e instanceof LedgerFailure) || !sent) throw e;
    c.out(`request partially recorded: ${id} saved and card sent, but ledger failed · card sent: ${id} · ledger write failed`);
    return 5; // The request and card exist; callers must not call this a refusal or invite a retry.
  }
  if (!sent) { archiveRequest(c, req, 'card-failed'); c.out(`request failed: the DR card did not send (rc ${r.status}) — use start --apply with the token`); return 1; }
  c.out(`card sent: ${id} · YES starts the move at the next tick · expires ${kst(req.expiresAt).hm}`);
  return 0;
}

/** Cron step: a crown YES on the pending card runs the same apply (all guards again) · NO or expiry closes the request. */
export async function doorTick(c: Ctx, observe: () => DoorObservation): Promise<number> {
  const req = readRequest(c);
  if (!req) {
    // DR-PHONE-TRIGGER failure path: a request file that exists but cannot be read is never «no request» in silence — set it aside
    // (so a new request can be made), record it and tell the crown. Nothing moves on an unreadable request.
    const path = stateFile(c, c.dp.files.request);
    if (!existsSync(path)) {
      const latest = newestDecision(homeIn(c.ports.home, c.lp.paths.decisionsDir), c.ports.now(), c.ports.readText.bind(c.ports));
      c.out(`tick: no request · decision ${latest?.id ?? '-'} · ledger ${history(c)}`);
      return 0;
    }
    let aside = setAsideRequest(c);
    if (aside === null) {
      aside = `failover-request.unreadable-${kst(c.ports.now()).compact}-${randomBytes(16).toString('hex')}.json`;
      let moved = false;
      // link is exclusive: even an improbable random-name collision cannot overwrite earlier evidence.
      try { linkSync(path, stateFile(c, aside)); unlinkSync(path); moved = true; } catch { /* leave the request for inspection */ }
      if (!moved) aside = null;
    }
    ledger(c, { action: 'request-unreadable', setAside: aside });
    await c.ports.send(`⚠️ Cloud move request unreadable (${c.dp.files.request}) — nothing moved · ${aside ? `set aside as ${aside} · ` : ''}send a new request if the move is still wanted`);
    c.out(`tick: request unreadable — nothing moved${aside ? ` · set aside as ${aside}` : ''}`);
    return 1;
  }
  // Expiry first, whatever the answer: a request at or past its expiry never moves anything (a late approval = a new card).
  if (c.ports.now() >= req.expiresAt) {
    archiveRequest(c, req, 'expired'); ledger(c, { action: 'expired', request: req.id });
    await c.ports.send(`⌛ Cloud move request ${req.id} expired — nothing moved · send a new request if the move is still wanted`);
    c.out(`tick: ${req.id} expired`); return 0;
  }
  let answers = '';
  try { answers = c.ports.readText(stateFile(c, c.dp.files.crownAnswers)); } catch { answers = ''; }
  const ans = crownAnswer(answers, req.id, req.expiresAt);   // and only answers stamped before expiry (defence in depth)
  if (ans === 'no') {
    archiveRequest(c, req, 'declined'); ledger(c, { action: 'declined', request: req.id });
    const hold = existsSync(homeIn(c.ports.home, c.lp.paths.hold));
    await c.ports.send(`⏸️ Cloud move ${req.id} declined (NO) · nothing moved · hold file ${hold ? `present (${c.lp.paths.hold} · remove it to allow the ladder again)` : 'absent'}`);
    c.out(`tick: ${req.id} declined`); return 0;
  }
  if (ans === 'yes') {
    // Consume the request before acting (atomic rename): a cancel or a second tick can no longer see it.
    const taken = stateFile(c, `failover-request.${req.id}.consuming.json`);
    try { renameSync(stateFile(c, c.dp.files.request), taken); } catch { c.out(`tick: ${req.id} already taken`); return 0; }
    const r = await doorStart(c, observe(), { apply: true, viaCard: { id: req.id, holder: req.holder, generation: req.generation, target: req.target, planned: req.planned === true }, reason: `crown YES on ${req.id} · ${req.reason}` });
    try { renameSync(taken, stateFile(c, `failover-request.${req.id}.${r.rc === 0 ? 'applied' : 'refused'}.json`)); } catch { /* leave the consuming marker */ }
    return r.rc;
  }
  return 0;
}

/** Stand-down before the VM acts: a NONE decision becomes the newest (the VM's startup pull then no-ops) · a pending card is closed.
 *  It cannot stop a move already running on the VM, and the start-only SA cannot stop the VM — that is the handback door (HQ-MOVE §11). */
export async function doorCancel(c: Ctx, reason: string): Promise<number> {
  const now = c.ports.now();
  const id = `DEC-${kst(now).compact}`;
  const dir = homeIn(c.ports.home, c.lp.paths.decisionsDir);
  mkdirSync(dir, { recursive: true });
  const file: DrDecisionFile = {
    decision_id: id, source: 'live', universe: 'ops', scenario: 'NONE', probes: { [c.controlHost]: 'up' }, consecutive: 0,
    first_seen_kst: kst(now).full, decided_kst: kst(now).full, deadline_kst: kst(now).full, target: c.lp.promotion.cloudTarget,
    approval: { required: false, by: 'OP', card_id: `cli:${c.controlHost}`, state: 'no' }, dry_run: true, reason: `door cancel · ${reason}`,
    fence: null, incident_id: `INC-DOOR-CANCEL-${id.replace(/^DEC-/, '')}`, control_host: c.controlHost,
  };
  writeAtomic(join(dir, `${id}.json`), `${JSON.stringify(file, null, 1)}\n`);
  const req = readRequest(c);
  if (req) archiveRequest(c, req, 'cancelled');
  ledger(c, { action: 'cancelled', decision: id, request: req?.id ?? null, reason });
  await c.ports.send(`⏹️ Cloud move stand-down · ${id} (NONE) is the newest decision · a VM boot now does nothing · a move already running needs the handback door`);
  c.out(`cancel: wrote ${join(c.lp.paths.decisionsDir, `${id}.json`)} (NONE)${req ? ` · closed ${req.id}` : ''} · if ${c.lp.promotion.cloudTarget} is RUNNING, stop it from the console or the HQ (this SA can only start)`);
  return 0;
}

export function extraStatus(c: Ctx): string[] {
  const lines: string[] = [];
  try {
    const g = parse(c.ports.readText(GOLDEN_POLICY)) as { golden_roles?: { role?: string; family?: string; source?: { project?: string } }[] };
    const hq = (g.golden_roles ?? []).find((r) => r.role === 'hq');
    if (hq?.family && hq.source?.project) {
      const r = c.ports.run('gcloud', ['compute', 'images', 'describe-from-family', hq.family, '--project', hq.source.project, '--format=value(name,creationTimestamp)']);
      lines.push(`  ·    golden          ${r.status === 0 ? r.stdout.trim().replace(/\s+/, ' · ') : `unreadable from this host (${hq.family})`}`);
    }
  } catch { lines.push('  ·    golden          policy unreadable'); }
  try {
    const b = parse(c.ports.readText(BACKUP_POLICY)) as { destinations?: { kind?: string; uri?: string; enabled?: boolean }[] };
    let said = false;
    for (const d of (b.destinations ?? []).filter((x) => x.kind === 'gcs' && x.enabled !== false && x.uri)) {
      const r = c.ports.run('gcloud', ['storage', 'cat', `${d.uri}/LATEST.json`]);
      if (r.status !== 0) continue;
      try {
        const l = JSON.parse(r.stdout) as { full?: string; incr?: string[]; tail?: string };
        lines.push(`  ·    backup LATEST   ${d.uri} · full ${l.full ?? '-'} · incr ${(l.incr ?? []).at(-1) ?? '-'} · tail ${l.tail ?? '-'}`); said = true; break;
      } catch { /* next destination */ }
    }
    if (!said) lines.push('  ·    backup LATEST   unreadable from this host');
  } catch { lines.push('  ·    backup LATEST   policy unreadable'); }
  return lines;
}

// ── main ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export function arg(argv: readonly string[], name: string): string | undefined { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; }

export function liveDoorPorts(configDir: string, channel: string): DoorPorts {
  const send = telegramSender(configDir);
  return {
    now: () => Math.floor(Date.now() / 1000),
    run: (cmd, args, env) => {
      const r = cmd === 'tailscale' && isStatusJson(args)
        ? spawnTailnetStatus({ timeout: 60_000, env: { ...process.env, ...env } })
        : spawnSync(cmd, [...args], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, ...(env ?? {}) } });
      return { status: r.status ?? (r.signal ? 128 : 1), stdout: r.stdout ?? '', stderr: `${r.stderr ?? ''}${r.error ? ` ${r.error.message}` : ''}` };
    },
    home: homedir(),
    env: process.env,
    readText: readUtf8,
    send: (text) => send(text, channel),
  };
}

/** The door's context from argv (--door-policy · --policy · --config-dir) — shared by this CLI and the DR bot poller. */
export function doorContext(argv: readonly string[], ports: DoorPorts | undefined, out: (line: string) => void, loaded?: DoorPolicy): { c: Ctx; configDir: string; observe: () => DoorObservation } {
  const read = ports ? (path: string) => ports.readText(path) : readUtf8;
  const dp = loaded ?? loadDoorPolicy(arg(argv, '--door-policy') ?? DR_DOOR_POLICY, read);
  const lp = loadDrLadderPolicy(arg(argv, '--policy') ?? DR_LADDER_POLICY);
  const configDir = arg(argv, '--config-dir') ?? getElanousConfigDir();
  let cfg: { hq?: { hostName?: string; standby?: string } } = {};
  try { cfg = JSON.parse(read(join(configDir, 'config.json'))); } catch { cfg = {}; }
  const p = ports ?? liveDoorPorts(configDir, lp.telegram.channel);
  const c: Ctx = { ports: p, lp, dp, controlHost: cfg.hq?.hostName ?? 'control', standby: cfg.hq?.standby ?? '', out };
  return { c, configDir, observe: () => observeDoor(p, lp, dp, c.standby) };
}

export async function drFailoverDoorMain(argv: readonly string[], ports?: DoorPorts, out: (line: string) => void = (l) => console.log(l)): Promise<number> {
  const sub = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'status';
  if (!['status', 'start', 'request', 'tick', 'watch', 'cancel', 'liveness'].includes(sub)) {
    out('usage: hq-failover status | start [--dry-run|--apply] [--reason ..] | request --reason .. | tick | watch [--follow <min>] | cancel --reason .. | liveness [--json] [--no-send]'); return 2;
  }
  if (argv.includes('--apply') && argv.includes('--dry-run')) { out('--apply and --dry-run are exclusive'); return 2; }
  // The trusted bundled signature is read before any probe or write, never from an alternate policy or injected port.
  let confirm: Record<string, unknown>;
  try { confirm = map(map(parse(readUtf8(DR_DOOR_POLICY)), 'root').confirm, 'confirm'); }
  catch (error) {
    if (sub === 'start' && argv.includes('--apply')) { out('apply refused: bundled confirmation policy unreadable (no probe ran, nothing was written, no VM was touched)'); return 3; }
    if (sub !== 'liveness') throw error;
    const lp = loadDrLadderPolicy(arg(argv, '--policy') ?? DR_LADDER_POLICY);
    const p = ports ?? liveDoorPorts(arg(argv, '--config-dir') ?? getElanousConfigDir(), lp.telegram.channel);
    return reportPolicyFailure(argv, p, lp, out);
  }
  let key: string; let token: string;
  try { key = need(confirm.env, 'confirm.env'); token = need(confirm.value, 'confirm.value'); }
  catch (error) {
    if (sub === 'start' && argv.includes('--apply')) { out('apply refused: bundled confirmation policy invalid (no probe ran, nothing was written, no VM was touched)'); return 3; }
    if (sub !== 'liveness') throw error;
    const lp = loadDrLadderPolicy(arg(argv, '--policy') ?? DR_LADDER_POLICY);
    const p = ports ?? liveDoorPorts(arg(argv, '--config-dir') ?? getElanousConfigDir(), lp.telegram.channel);
    return reportPolicyFailure(argv, p, lp, out);
  }
  if (sub === 'start' && argv.includes('--apply') && (ports?.env ?? process.env)[key] !== token) {
    out(`apply refused: ${key}=${token} is required (no probe ran, nothing was written, no VM was touched)`); return 3;
  }
  // A broken door policy must still let liveness report it.
  let dp: DoorPolicy;
  try { dp = loadDoorPolicy(arg(argv, '--door-policy') ?? DR_DOOR_POLICY, ports && ((path) => ports.readText(path))); }
  catch (error) {
    if (sub !== 'liveness') throw error;
    const lp = loadDrLadderPolicy(arg(argv, '--policy') ?? DR_LADDER_POLICY);
    const p = ports ?? liveDoorPorts(arg(argv, '--config-dir') ?? getElanousConfigDir(), lp.telegram.channel);
    return reportPolicyFailure(argv, p, lp, out);
  }
  const { c, configDir, observe } = doorContext(argv, ports, out, dp);
  const { lp, ports: p } = c;
  if (sub === 'liveness') return drLivenessMain(argv, c, configDir, observe, p.getMe);
  if (sub === 'tick') return withDoorLock(c, 'tick', () => doorTick(c, observe));
  if (sub === 'start') {
    const apply = argv.includes('--apply');
    if (!apply) return withDoorLock(c, 'preview', async () => (await doorStart(c, observe(), { apply: false, reason: 'dry-run' })).rc);
    return withDoorLock(c, 'start', async () => (await doorStart(c, observe(), { apply: true, reason: arg(argv, '--reason') ?? 'control-host door (typed confirm)' })).rc);
  }
  if (sub === 'cancel') {
    const reason = arg(argv, '--reason');
    if (!reason) { out('cancel needs --reason "<why>"'); return 2; }
    return withDoorLock(c, 'cancel', () => doorCancel(c, reason));
  }
  if (sub === 'request') {
    const reason = arg(argv, '--reason');
    if (!reason) { out('request needs --reason "<why>"'); return 2; }
    return withDoorLock(c, 'request', () => doorRequest(c, observe(), reason));
  }
  const o = observe();
  const j = judgeDoor(o, lp, dp);
  if (argv.includes('--json')) { out(JSON.stringify({ observation: o, judgement: j }, null, 1)); return 0; }
  printObservation(c, o, j);
  if (sub === 'status') {
    for (const l of extraStatus(c)) out(l);
    const req = readRequest(c);
    out(`  ·    request         ${req ? `${req.id} (expires ${kst(req.expiresAt).hm})` : 'none'}`);
    out(`door: ${j.open ? 'OPEN — the HQ is down by the ladder rule; start --dry-run shows the plan' : 'CLOSED — nothing to do from here'}`);
    return 0;
  }
  // watch: one line per change until the lease moves to the target or the time runs out.
  const followMin = Number(arg(argv, '--follow') ?? 0);
  const until = o.at + Math.max(0, followMin) * 60;
  let last = '';
  for (;;) {
    const w = sub === 'watch' && last ? observe() : o;
    const line = `${kst(w.at).hm} vm ${w.vm.status ?? '?'} · lease ${w.lease ? `${w.lease.holder} gen ${w.lease.generation}` : '?'} · ${w.target} ping ${word(w.lease?.holder === w.target ? w.hq.ping : null)} · decision ${w.latest?.id ?? '-'} · ledger ${history(c)}`;
    if (line !== last) { out(line); last = line; }
    if (w.lease?.holder === w.target) { out(`lease is on ${w.target} — the cloud HQ holds writes`); return 0; }
    if (p.now() >= until) return 0;
    await Bun.sleep(30_000);
  }
}

if (import.meta.main) drFailoverDoorMain(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(`hq-failover: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; });
