import { stateDirSourceForChild } from '../../agent/identity-env.js';
import { recordFileWatcherMemory } from './file-watcher-alert.js';
import { parseFileWatcherMemory } from './file-watcher-memory.js';
import { HOST_DISKS_DF, hostDisks } from '../host-disk.js';
import { loadRoomPolicy } from '../../guardian/host-room.js';
import { ceoNotifyFloor, classifyCeoNotice, reconcileNotifyLiveness } from '../../domains/ceo-notify-floor.js';
// kit/homeostasis/live — the live ports of the homeostasis kit (inner sidecar · outer pass · playbooks · off-HQ probe). Every door
// is an existing one: the eln CLI of THIS package (bin/elanous.mjs) for ticks · the msg store receipts for the fold · the world
// ledger host rows for exclusion · kit/host-exec for remote hosts · the telegram report door for cards · the agent memory for case
// rows and lessons. Nothing here decides — judge.ts / inner.ts / outer.ts / playbook.ts do.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { liveInstallProbe } from '../serve-upgrade-watch/index.js';
import { appendJsonl, cardDue, emitDutyFacts, heartbeatPath, homeoRoot, readFact, readJson, readQueue, writeJsonAtomic, type Heartbeat } from './ledger.js';
import { foldPlan, judgeDuty, type DutyRow, type LadderState } from './judge.js';
import type { InnerPorts, InnerState } from './inner.js';
import type { OuterPorts } from './outer.js';
import { holdClass, runPlaybook, repoText, type KitPorts, type KitState } from './playbook.js';
import { acquireLease, leaseDir, leaseHolder, releaseLease, renewLease } from './lease.js';
import { learnRung } from './learn.js';
import { loadAgentHomeostasis, observePath, type HomeostasisSpec, type KitPolicy } from './spec.js';

const REPO = resolve(import.meta.dir, '../../..');
export const liveStateRoot = (): string => (require('../../instance/resolve.js') as typeof import('../../instance/resolve.js')).effectiveInstanceRoot();
const agentHomeOf = (stateRoot: string, id: string): string => join(stateRoot, 'loop-agents', id);
/** Resolved CLI entry on `<prefix>/current` when running from an installed build; falls back to the local checkout bin. */
export function currentElnBin(packageRoot: string = REPO): string {
  try {
    const root = realpathSync(packageRoot);
    if (basename(root) === 'elanous' && basename(resolve(root, '..')) === 'node_modules' && basename(resolve(root, '..', '..', '..')) === 'versions') {
      const prefix = resolve(root, '..', '..', '..', '..');
      const curBin = join(prefix, 'current', 'node_modules', 'elanous', 'bin', 'elanous.mjs');
      if (existsSync(curBin)) return curBin;
    }
  } catch { /* fallback to package root bin */ }
  return join(packageRoot, 'bin', 'elanous.mjs');
}
/** The eln CLI of this very package (or `<prefix>/current` when installed) — never a PATH lookup. */
export const elnArgv = (argv: readonly string[]): string[] => [process.execPath, currentElnBin(REPO), ...argv];
const fill = (s: string, id: string) => s.replaceAll('{id}', id);

/** Whether `stateRoot` belongs to a simulation world (`/.universe/`, `sim-world/`) or a test folder (`.elanous-test/`). */
export function isSimOrTestStateRoot(stateRoot: string): boolean {
  const norm = resolve(stateRoot).replaceAll('\\', '/');
  return /(?:^|\/)(?:\.universe|sim-world|\.elanous-test)(?:\/|$)/u.test(norm);
}

const PULSE_OWN_END_SEC = 10; // not-policy: TERM, the grace and one ledger line
/** Spawn a product door detached (the watchdog never waits on a tick). */
/** `capSec` (HOMEOSTASIS-RETICK-CAP · OP 12-09 20:2x KST): a run cap for a door that is one bounded run (a tick) — the same cap the
 *  trigger registry gives that agent's run. Past it the run gets SIGTERM (the CLI watchdog then stops its whole group). The inner
 *  re-tick had none: 12-09 a train-manager tick spawned here ran 89 min holding the tick lock. Omit for a long-lived door (the
 *  inner sidecar itself). */
export function spawnDoor(argv: readonly string[], stateRoot: string, tag: string, capSec?: number, command: typeof elnArgv = elnArgv, opts?: { allowSim?: boolean }): { ok: boolean; line: string } {
  try {
    if (argv[0] === 'loop' && argv[1] === 'homeostasis' && argv[2] === 'inner' && isSimOrTestStateRoot(stateRoot) && !opts?.allowSim && !argv.includes('--allow-sim')) {
      return { ok: true, line: `skipped inner watchdog in simulated/test state folder (${stateRoot})` };
    }
    const guardianPulse = argv[0] === 'loop' && argv[1] === 'guardian' && argv[2] === 'pulse';
    if (guardianPulse) {
      const { pulseHome, pulseRunMaxSec } = require('../guardian-pulse/pulse-turn.js') as typeof import('../guardian-pulse/pulse-turn.js');
      const { readHeldTick } = require('../tick-lock/locked-tick.js') as typeof import('../tick-lock/locked-tick.js');
      capSec = pulseRunMaxSec(stateRoot);
      const holder = readHeldTick(pulseHome(stateRoot), Date.now());
      if (holder && Date.now() - Date.parse(holder.startedAt) < capSec * 1000) return { ok: true, line: `guardian pulse already running · pid ${holder.pid} · since ${holder.startedAt}` };
    }
    const log = join(homeoRoot(stateRoot), 'doors', `${tag}.log`); mkdirSync(join(homeoRoot(stateRoot), 'doors'), { recursive: true });
    const fd = openSync(log, 'a');
    const eln = command(argv);
    const cap = capSec !== undefined && Number.isFinite(capSec) && capSec > 0 ? Math.ceil(capSec) : 0, capped = cap > 0;
    // A pulse ends itself at its limit and writes down where it was: this timer comes a little later.
    const after = guardianPulse ? cap + PULSE_OWN_END_SEC : cap;
    // sh: run · a sleeper that TERMs it at the cap · the run's own exit code
    const [cmd, ...args] = capped
      ? ['/bin/sh', '-c', `"$@" & p=$!; ( trap 'kill "$s" 2>/dev/null' TERM; sleep ${after} & s=$!; wait "$s" || exit; echo 'door timed out' >&2; kill -TERM "$p" 2>/dev/null ) & w=$!; wait "$p"; c=$?; kill "$w" 2>/dev/null; wait "$w" 2>/dev/null; if [ "$c" != 0 ]; then echo "door failed: exit $c" >&2; fi; exit $c`, 'door', ...eln]
      : eln;
    let c: ReturnType<typeof spawn>;
    try { c = spawn(cmd!, args, { detached: true, stdio: ['ignore', fd, fd], env: { ...process.env, ELANOUS_STATE_DIR: stateRoot, ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(stateRoot) } }); } finally { closeSync(fd); } // the child holds its own copy
    c.on('error', e => { try { appendFileSync(log, `door failed: ${e.message}\n`); } catch { /* no writable log */ } });
    c.on('exit', (code, signal) => { if (code !== 0) try { appendFileSync(log, `door failed: ${signal ?? `exit ${code}`}\n`); } catch { /* no writable log */ } });
    c.unref();
    return { ok: true, line: `spawned pid ${c.pid} · eln ${argv.join(' ')}${capped ? ` · cap ${cap}s` : ''}` };
  } catch (e) { return { ok: false, line: e instanceof Error ? e.message : String(e) }; }
}

/** The trigger registry's run cap for an agent's tick (trigger-registry.yaml run_timeout ⊕ agent.yaml failure.goal_deadline_min) ·
 *  undefined = unreadable (the door then runs uncapped, as before). */
export function registryTickCapSec(agent: string, trigger: string | null): number | undefined {
  try {
    const tl = require('../../loops/trigger-launch.js') as typeof import('../../loops/trigger-launch.js');
    let goal: number | undefined;
    try {
      const y = (require('yaml') as typeof import('yaml')).parse(readFileSync(join(REPO, 'graphs', 'loop-agents', agent, 'agent.yaml'), 'utf8')) as { wake?: { failure?: { goal_deadline_min?: unknown } } } | null;
      const g = y?.wake?.failure?.goal_deadline_min; if (typeof g === 'number' && g > 0) goal = g;
    } catch { /* default cap */ }
    return tl.runTimeoutSec(tl.loadRunTimeoutPolicy(), trigger ?? `${agent}-agent`, goal);
  } catch { return undefined; }
}

const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EPERM') return false; }
  const r = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8', timeout: 2000 });
  const stat = (r.stdout ?? '').trim();
  return !(r.status === 0 && stat.startsWith('Z'));
};
const cmdline = (pid: number): string => { try { return readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/gu, ' '); } catch { const r = spawnSync('ps', ['-ww', '-o', 'args=', '-p', String(pid)], { encoding: 'utf8' }); return r.stdout ?? ''; } };

// ── cards (Telegram through the existing report door ⊕ one COS digest row) ────────────────────────────────────────────────
const pending: Promise<unknown>[] = [];
export function sendCard(stateRoot: string, key: string, line: string, repeatMin: number, now: Date, digestTo: string): boolean {
  if (classifyCeoNotice(line, 'op-report', { root: stateRoot, now }) === 'routine') {
    ceoNotifyFloor(line, 'op-report', { root: stateRoot, now });
    digestRow(stateRoot, digestTo, line, now);
    return false;
  }
  if (!cardDue(stateRoot, key, repeatMin, now)) return false;
  appendJsonl(join(homeoRoot(stateRoot), 'cards.jsonl'), { at: now.toISOString(), key, line });
  if (process.env.ELANOUS_HOMEOSTASIS_NO_NOTIFY !== '1') {
    pending.push((async () => {
      try { const [{ sendTelegramReport }, { getUserConfig }] = await Promise.all([import('../../telegram-report.js'), import('../../user-config.js')]); await sendTelegramReport(getUserConfig(), line, { markdown: false, kind: 'op-report' }); } catch { /* the ledger row stays */ }
    })());
  }
  digestRow(stateRoot, digestTo, line, now);
  return true;
}
/** COS gets ONE digest row per card (notification only — COS never acts on it). */
export function digestRow(stateRoot: string, to: string, line: string, now: Date): void {
  appendJsonl(join(homeoRoot(stateRoot), 'digest.jsonl'), { at: now.toISOString(), to, line });
}
export async function flushCards(): Promise<void> {
  // Renewal may enqueue a handoff card while it runs. Drain that notification too.
  while (pending.length) await Promise.allSettled(pending.splice(0));
}

// ── case rows ⊕ lessons (the owner's existing memory) ──────────────────────────────────────────────────────────────────────
export function recordRung(stateRoot: string, spec: HomeostasisSpec | null, agent: string, kind: string, subject: string, why: string, extra: Record<string, unknown>, now: Date): void {
  try {
    const { fileAgentMemory } = require('../../loop-agent/memory.js') as typeof import('../../loop-agent/memory.js');
    const mem = fileAgentMemory(stateRoot, agent, 'OP');
    const by = String(extra.by ?? extra.deputy ?? 'HOMEOSTASIS');
    mem.appendCase({ at: now.toISOString(), kind, subject, why: why.slice(0, 400), decidedBy: by, supervisedBy: 'OP', extra } as Parameters<typeof mem.appendCase>[0]);
    const rung = String(extra.rung ?? '');
    if (spec && rung && rung !== 'resolve') learnRung(mem, { duty: String(extra.duty ?? 'inner'), rung, why, by, promoteAfter: spec.learn.promoteAfter, now },
      (_key, line) => digestRow(stateRoot, spec.escalation.digestTo, line, now)); // a learned lesson is an info line, never a 대표 message
  } catch { /* a ledger write never stops the watchdog */ }
}

// ── inner ports ────────────────────────────────────────────────────────────────────────────────────────────────────────────
export function innerPorts(spec: HomeostasisSpec, stateRoot = liveStateRoot()): InnerPorts {
  const home = agentHomeOf(stateRoot, spec.agent);
  const statePath = join(homeoRoot(stateRoot), 'inner', `${spec.agent}.state.json`);
  const lockPath = observePath(fill(spec.turnLock, spec.agent).replaceAll('{trigger}', spec.trigger ?? `${spec.agent}-agent`), stateRoot, home);
  const installProbe = liveInstallProbe(REPO);
  return {
    now: () => new Date(), pid: process.pid,
    ...(installProbe ? {
      build: installProbe.running.id,
      upgradePending: () => {
        const cur = installProbe.installed();
        return cur && cur.id !== installProbe.running.id ? { from: installProbe.running.id, to: cur.id } : null;
      },
    } : {}),
    fact: o => readFact(o, stateRoot, home, Date.now(), spec.skewToleranceMin),
    inbox() {
      const { openMsgStoreReadOnly } = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
      const store = openMsgStoreReadOnly(join(stateRoot, 'msg', 'messages.db'));
      try {
        const r = store.db.query(`SELECT COUNT(*) AS n, MIN(m.created_at) AS oldest FROM msg_messages m WHERE m.recipient = ? AND m.sender != ?
          AND NOT EXISTS (SELECT 1 FROM msg_message_acks k WHERE k.message_id = m.id AND k.recipient = m.recipient)`).get(spec.address, spec.address) as { n: number; oldest: string | null } | undefined;
        return { depth: r?.n ?? 0, oldestMin: r?.oldest ? Math.max(0, (Date.now() - Date.parse(r.oldest)) / 60_000) : 0 };
      } finally { try { store.db.close(); } catch { /* closed */ } }
    },
    turn() {
      if (!existsSync(lockPath)) return null;
      const pid = Number(readFileSync(lockPath, 'utf8').split('\n')[0]);
      if (!Number.isInteger(pid) || pid <= 0 || !alive(pid)) return null;
      return { pid, ageMin: (Date.now() - statSync(lockPath).mtimeMs) / 60_000 };
    },
    proc(pid) {
      const r = spawnSync('ps', ['-o', 'rss=,pcpu=', '-p', String(pid)], { encoding: 'utf8', timeout: 5_000 });
      const [rss, cpu] = (r.stdout ?? '').trim().split(/\s+/u).map(Number);
      return r.status === 0 && Number.isFinite(rss) ? { rssMb: Math.round((rss ?? 0) / 1024), cpuPct: Number.isFinite(cpu) ? cpu! : null } : null;
    },
    cancelTurn(pid) {
      // exact PID only — the pid the turn lock names, alive now (never a pattern kill)
      try { process.kill(pid, 'SIGTERM'); return { ok: true, line: `SIGTERM pid ${pid} (turn lock holder)` }; } catch (e) { return { ok: false, line: (e as Error).message }; }
    },
    fold: () => liveFold(spec, stateRoot, new Date()),
    door: argv => spawnDoor(argv, stateRoot, `${spec.agent}-inner`, registryTickCapSec(spec.agent, spec.trigger)),
    readState: () => readJson<InnerState>(statePath),
    writeState: s => writeJsonAtomic(statePath, s),
    heartbeat: hb => { writeJsonAtomic(heartbeatPath(stateRoot, spec.agent), hb); try { (require('../heartbeat/index.js') as typeof import('../heartbeat/index.js')).beat(`homeostasis:${spec.agent}`, { everyMin: Math.max(1, Math.ceil(spec.inner.sampleSec / 60)), saw: hb.duties.filter(d => d.state === 'late').length, last: hb.status, root: stateRoot }); } catch { /* beats ledger optional */ } },
    facts: (prev, rows, at) => { emitDutyFacts(stateRoot, spec.agent, 'inner', prev, rows, at); },
    record: (action, why, line, at) => recordRung(stateRoot, spec, spec.agent, 'homeostasis', `inner:${action}`, `self-heal ${action} — ${why} · ${line}`, { rung: 'self-heal', duty: 'inner', action, by: `${spec.address}/inner` }, new Date(at)),
  };
}

/** Self-heal ②: fold the backlog into ONE digest. Crown and P0 mail are never folded (re-checked per mail at write time — E6).
 *  The digest is delivered, not just counted (review #42826 must-fix 6): one digest mail to the agent itself (a readable line per
 *  folded mail ⊕ the full list file with every id) — and only after that delivery are the originals marked seen. A failed delivery
 *  returns ok:false with every original still unread. */
export const DIGEST_SENDER = 'HOMEOSTASIS';
export const DIGEST_REF = 'homeostasis-digest:';
export function liveFold(spec: HomeostasisSpec, stateRoot: string, now: Date, storeIn?: import('../../msg/msg-store.js').MsgStore): { ok: boolean; line: string } {
  const { openMsgStore } = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
  const { isCrownProtectedInboxMail } = require('../../loop-agent/own-inbox.js') as typeof import('../../loop-agent/own-inbox.js');
  const { mailBypassesWindow } = require('../mail-route/policy.js') as typeof import('../mail-route/policy.js');
  const store = storeIn ?? openMsgStore(join(stateRoot, 'msg', 'messages.db'));
  try {
    const ids = store.db.query(`SELECT m.id FROM msg_messages m WHERE m.recipient = ? AND m.sender != ?
      AND NOT EXISTS (SELECT 1 FROM msg_message_acks k WHERE k.message_id = m.id AND k.recipient = m.recipient) ORDER BY m.id DESC LIMIT ?`)
      .all(spec.address, spec.address, spec.fold.cap + spec.fold.maxPerRun) as Array<{ id: number }>;
    // an earlier digest is the agent's reading — never folded into the next one
    const isProtected = (m: import('../../msg/msg-store.js').Message): boolean => isCrownProtectedInboxMail(m) || mailBypassesWindow(m) || (m.refs ?? []).some(r => r.startsWith(DIGEST_REF));
    const rows = ids.map(r => { const m = store.getMessage(r.id); return { id: r.id, protected: !m || isProtected(m) }; });
    const plan = foldPlan(rows, spec.fold);
    if (!plan.fold.length) return { ok: true, line: `inbox ${rows.length} ≤ cap ${spec.fold.cap} — nothing to fold` };
    // unique per fold run (two folds in one millisecond never share a digest or a list file)
    const run = `${spec.agent}-${now.toISOString().replace(/[-:.]/gu, '')}-${randomBytes(4).toString('hex')}`;
    const reason = `handled-by:digest:${run}`;
    // ① read what folds (re-checked: a mail that is a crown/P0 by now is never folded — E6)
    const items: Array<{ id: number; from: string; kind: string; at: string; summary: string }> = []; let skipped = 0;
    for (const id of [...plan.fold].sort((x, y) => x - y)) {
      const m = store.getMessage(id);
      if (!m || isProtected(m)) { skipped++; continue; }
      items.push({ id, from: m.from, kind: m.kind ?? 'info', at: m.createdAt, summary: m.body.replace(/\s+/gu, ' ').trim().slice(0, spec.fold.summaryChars) });
    }
    if (!items.length) return { ok: true, line: `nothing foldable · skipped ${skipped}` };
    const senderCount = new Map<string, number>();                       // a Map — a sender named `constructor` / `__proto__` counts right
    for (const it of items) senderCount.set(it.from, (senderCount.get(it.from) ?? 0) + 1);
    const bySender = Object.fromEntries(senderCount);                     // fromEntries defines own data properties (`__proto__` too)
    const senders = [...senderCount].map(([k, v]) => `${k} ${v}`).join(' · ');
    const lineOf = (it: (typeof items)[number]): string => `#${it.id} ${it.from} ${it.kind} ${it.at}: ${it.summary}`;
    // ② deliver: the full list file, then ONE digest mail to the agent itself — a failure here leaves every original unread
    const listRel = join('homeostasis', 'digests', `${run}.md`);
    let digestId: number;
    try {
      mkdirSync(join(homeoRoot(stateRoot), 'digests'), { recursive: true });
      writeFileSync(join(stateRoot, listRel), [`# ${spec.address} backlog digest ${run}`, `folded ${items.length} · ${senders}`, '', ...items.map(lineOf), ''].join('\n'), { flag: 'wx' }); // never overwrite another run's list
      const shown = items.slice(-spec.fold.digestLines);
      const body = [`[homeostasis digest ${run}] ${items.length} older unread mails folded (newest ${plan.kept} and protected ${plan.protectedKept} left unread).`,
        `by sender: ${senders}`,
        ...shown.map(lineOf),
        ...(items.length > shown.length ? [`… ${items.length - shown.length} older lines in the full list`] : []),
        `full list (every folded id): {state}/${listRel}`].join('\n');
      digestId = store.post({ from: DIGEST_SENDER, to: spec.address, kind: 'info', intent: 'info', body, refs: [`${DIGEST_REF}${run}`] }, { dedupe: false }).id;
    } catch (e) { return { ok: false, line: `digest delivery failed — nothing folded (${e instanceof Error ? e.message : String(e)})` }; }
    // ③ only now mark the originals (re-read once more at write time — E6)
    let folded = 0; const foldedIds: number[] = [];
    for (const it of items) {
      const m = store.getMessage(it.id);
      if (!m || isProtected(m)) { skipped++; continue; }
      try {
        store.recordReceipt({ messageId: it.id, recipient: spec.address, state: 'delivered', source: 'loop-agent', reason });
        if (store.recordReceipt({ messageId: it.id, recipient: spec.address, state: 'seen', source: 'loop-agent', reason }).recorded) { folded++; foldedIds.push(it.id); }
      } catch { /* this one stays unread — it is in the digest too, never lost */ }
    }
    appendJsonl(join(homeoRoot(stateRoot), 'digests.jsonl'), { at: now.toISOString(), run, agent: spec.agent, address: spec.address, folded, skipped, protectedKept: plan.protectedKept, kept: plan.kept, bySender, ids: foldedIds, digestMessageId: digestId, list: listRel, reason });
    return { ok: true, line: `folded ${folded} into digest ${run} (mail #${digestId}) · protected kept ${plan.protectedKept} · skipped ${skipped}` };
  } finally { if (!storeIn) try { store.db.close(); } catch { /* closed */ } }
}

// ── playbook (emergency kit) ports ────────────────────────────────────────────────────────────────────────────────────────
export function kitPorts(stateRoot = liveStateRoot(), digestTo = 'COS', cardRepeatMin = 240): KitPorts {
  const statePath = join(homeoRoot(stateRoot), 'emergency-state.json');
  const me = hostname().split('.')[0]!;
  const rl = require('../../resource-ledger/resource-ledger.js') as typeof import('../../resource-ledger/resource-ledger.js');
  const { foldWorld } = require('../../resource-ledger/world-registry.js') as typeof import('../../resource-ledger/world-registry.js');
  const { readWorldView } = require('../../resource-ledger/room-view.js') as typeof import('../../resource-ledger/room-view.js');
  const ledgerPath = rl.resourceLedgerPath(stateRoot);
  const world = () => readWorldView(ledgerPath, new Date());
  const isLocal = (h: string) => h === '-' || h === me;
  const sh = (host: string, cmd: string): { ok: boolean; out: string } => {
    if (isLocal(host)) { const r = spawnSync('sh', ['-c', cmd], { encoding: 'utf8', timeout: 120_000 }); return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}` }; }
    const { execOnHost } = require('../host-exec/index.js') as typeof import('../host-exec/index.js');
    const r = execOnHost({ host, command: cmd, kind: 'exec', allowUnroutedHost: true });
    return { ok: r.status === 'ok', out: `${r.stdout}${r.stderr}` || r.status };
  };
  return {
    now: () => new Date(),
    hosts() {
      const { resourceFacts } = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
      const holds = new Map(world().actors.filter(a => a.kind === 'host' || a.kind === 'vm').map(a => [a.host, a.meta.maintenance as { by?: string; note?: string } | null | undefined]));
      return resourceFacts({ ledgerPath, fresh: true }).hosts.filter(h => !h.paid || h.paidApproved).map(h => {
        const hold = holds.get(h.host);
        return { host: h.host, hq: h.hq, paid: h.paid, preemptible: h.preemptible, tags: h.tags, health: h.health, note: h.note, ...(hold?.by === 'homeostasis' && typeof hold.note === 'string' ? { holdNote: hold.note } : {}) };
      });
    },
    reachable: host => sh(host, 'true').ok,
    diskSpace(host) { const r = sh(host, HOST_DISKS_DF); return r.ok ? hostDisks(r.out) : null; },
    roomPolicy() { try { return loadRoomPolicy(stateRoot); } catch { return null; } },
    runDoor(host, argv) { const r = sh(host, isLocal(host) ? elnArgv(argv).map(a => `'${a.replace(/'/gu, `'\\''`)}'`).join(' ') : `elanous ${argv.map(a => `'${a.replace(/'/gu, `'\\''`)}'`).join(' ')}`); return { ok: r.ok, line: r.out.trim().split('\n').slice(-1)[0]?.slice(0, 200) ?? '' }; },
    setHealth(host, health, note, confirmedReachHold) {
      try {
        const now = new Date();
        const at = now.toISOString();
        const by = 'homeostasis:kit';
        const rows = rl.recordWorldEventsWith(ledgerPath, events => {
          const actor = foldWorld(events, now).actors.find(a => a.host === host && (a.kind === 'host' || a.kind === 'vm'));
          const id = actor?.id ?? `host:${host}`;
          const maintenance = actor?.meta.maintenance as { by?: unknown; note?: unknown } | null | undefined;
          if (maintenance && maintenance.by !== 'homeostasis') return [];
          // Match the hold observed by the successful probe under the write lock (null requires no active hold).
          if (confirmedReachHold !== undefined && (confirmedReachHold === null ? Boolean(maintenance) : maintenance?.note !== confirmedReachHold)) return [];
          const healthNote = note.slice(0, 160);
          const meta = health === 'unhealthy'
            ? { health: 'reserved', healthNote, maintenance: { phase: 'maintenance', by: 'homeostasis', note: healthNote } }
            : { health: 'healthy', healthNote, maintenance: null, unreachableSince: null };
          const update = { event: 'world-actor' as const, at, by,
            actor: { id, kind: (actor?.kind ?? 'host') as 'host' | 'vm', mode: 'owner' as const, registered: true, host, meta } };
          if (health !== 'healthy' || typeof confirmedReachHold !== 'string' || holdClass(confirmedReachHold) !== 'reach') return [update];
          // The probe proves only this host's heartbeat. Keep the health transition and beat in the same append.
          return [update, { event: 'world-sweep', at, by, scope: by, ok: true,
            appeared: [], gone: [], beats: { [id]: at }, counts: {} }];
        });
        return rows.length > 0;
      } catch { return false; }
    },
    creds() {
      const ck = require('../credential-keeper/index.js') as typeof import('../credential-keeper/index.js');
      return ck.packCredentialHomes().map(h => { const m = ck.codexAuthMeta(h.home); return { id: `${h.provider}:${h.account}`, expiresAtMs: m?.expiresAt ?? null }; });
    },
    renewCredentials(warnHours) {
      const now = this.now();
      const row = (outcome: string) => this.row({ at: now.toISOString(), kind: 'credential-renewal', outcome });
      pending.push((async () => {
        try {
          const { renewExpiringHandles } = await import('../../res-policy/credential-renewal.js');
          const { resolveResPolicy } = await import('../../res-policy/policy.js');
          const policy = resolveResPolicy(undefined);
          await renewExpiringHandles(join(stateRoot, 'vault'), me,
            { ...policy, credentials: { ...policy.credentials, expiryWarnHours: warnHours } }, now,
            ({ body }, key) => this.card(key, body));
          row('completed');
        } catch {
          row('failed');
          this.card('credential-renewal-failed', 'Credential renewal failed. Check the renewal audit and complete renewal with the credential owner.');
        }
      })());
    },
    reap(host, pid, match) {
      // exact pid only · the command line must still contain `match` at signal time (pid reuse guard) · never pkill
      const q = `'${match.replace(/'/gu, `'\\''`)}'`;
      const r = sh(host, `c=$(ps -o args= -p ${pid} 2>/dev/null) || { echo gone; exit 0; }; case "$c" in *${q}*) kill -TERM ${pid} && echo reaped ;; *) echo mismatch; exit 3 ;; esac`);
      const out = r.out.trim().split('\n').pop() ?? '';
      return { ok: r.ok && (out === 'reaped' || out === 'gone'), line: out || 'no output' };
    },
    fileWatcherAlert: (host, reading, threshold) => recordFileWatcherMemory(stateRoot, host, reading, threshold),
    fileWatcherMemory(host) {
      // A single top sample includes compressed and swapped memory in MEM. No process is signalled.
      const r = sh(host, "sample=$(top -l 1 -stats pid,command,mem) || exit 1; printf '%s\\n' \"$sample\" | awk '$2 == \"fseventsd\" { print $3 }'; uptime");
      return r.ok ? parseFileWatcherMemory(r.out) : null;
    },
    loadRatio(host) {
      const r = sh(host, "l=$(cut -d' ' -f1 /proc/loadavg 2>/dev/null || sysctl -n vm.loadavg | tr -d '{}' | awk '{print $1}'); c=$(nproc 2>/dev/null || sysctl -n hw.ncpu); echo \"$l $c\"");
      const [l, c] = (r.out.trim().split('\n').pop() ?? '').split(' ').map(Number);
      return r.ok && Number.isFinite(l) && Number.isFinite(c) && c! > 0 ? l! / c! : null;
    },
    retick: agent => spawnDoor(['loop', 'agent', agent, 'tick'], stateRoot, `${agent}-kit`, registryTickCapSec(agent, null)),
    deputy(agent, opts = {}) {
      const { spec } = loadAgentHomeostasis(agent);
      if (!spec?.deputy) return { ok: false, line: `${agent}: no deputy declared` };
      const by = loadAgentHomeostasis(spec.deputy).spec?.address ?? spec.deputy.toUpperCase();
      const lateAll = spec.duties.filter(d => d.playbook && d.id !== spec.recoversBy && judgeDuty(d, readFact(d.observe, stateRoot, agentHomeOf(stateRoot, agent), Date.now(), spec.skewToleranceMin), null, Date.now()).state === 'late');
      // The dispatching duty already holds the owner's lease and cannot re-enter itself.
      const skip = new Set(opts.skip ?? []);
      const skipped = lateAll.filter(d => skip.has(d.id)).map(d => `${d.id}:dispatching`);
      const late = lateAll.filter(d => !skip.has(d.id));
      if (!late.length) return { ok: true, line: [`${agent}: no late duty for the deputy`, ...skipped].join(' · ') };
      // A matching completion fact lets the deputy report coverage without re-entering the lease.
      const out = late.map(d => {
        try {
          const r = runDutyPlaybook(agent, d.id, by, true, stateRoot, this);
          if (r.result !== null) return { line: `${d.id}:${r.lease}`, ran: r.result.failed.length === 0 };
          const fact = readJson<{ leaseGen?: number }>(dutyFactPath(stateRoot, agent, d.id, by));
          const grant = leaseHolder(leaseDir(stateRoot), `${agent}.${d.id}`, new Date());
          if (grant?.holder === by && fact?.leaseGen === grant.gen) return { line: `${d.id}:covered by ${by}`, ran: true };
          return { line: `${d.id}:${r.lease}`, ran: false };
        } catch (e) {
          return { line: `${d.id}:error ${(e as Error).message.slice(0, 80)}`, ran: false };
        }
      });
      return { ok: out.every(x => x.ran), line: `deputy ${by} · ${[...out.map(x => x.line), ...skipped].join(' ')}` };
    },
    restart(agent) {
      const { spec } = loadAgentHomeostasis(agent);
      if (!spec) return { ok: false, line: `${agent}: no homeostasis contract (no sanctioned restart door)` };
      const argv = spec.doors.restart.map(x => x.replaceAll('{id}', agent));
      const cap = agent === 'guardian' && argv[0] === 'loop' && argv[1] === 'guardian' && argv[2] === 'pulse'
        ? (require('../guardian-pulse/pulse-turn.js') as typeof import('../guardian-pulse/pulse-turn.js')).pulseRunMaxSec(stateRoot) : undefined;
      return spawnDoor(argv, stateRoot, `${agent}-restart`, cap);
    },
    measure(agent) {
      const { spec } = loadAgentHomeostasis(agent);
      if (!spec) return null;
      const now = Date.now();
      const rows = spec.duties.map(d => judgeDuty(d, readFact(d.observe, stateRoot, agentHomeOf(stateRoot, agent), now, spec.skewToleranceMin), null, now));
      const pick = (s: string) => rows.filter(r => r.state === s).map(r => r.id);
      return `late:${pick('late').join(',') || '-'} · unmeasured:${pick('unmeasured').join(',') || '-'} · ok:${pick('ok').length}`;
    },
    note: line => digestRow(stateRoot, digestTo, line, new Date()),
    card: (key, line) => { sendCard(stateRoot, key, line, cardRepeatMin, new Date(), digestTo); },
    row: r => {
      appendJsonl(join(homeoRoot(stateRoot), 'emergency.jsonl'), r);
      // the duty's own fact (coord COORD-HOMEOSTASIS-NO-FALSE-ALARM ③): one small file per (owner · duty · by) that the duty observer
      // reads — never a needle in the shared emergency log, whose tail every host row of every run pushes along
      if (r.kind === 'playbook-done' && r.ok !== false && typeof r.duty === 'string' && typeof r.by === 'string' && typeof r.at === 'string')
        writeJsonAtomic(dutyFactPath(stateRoot, String(r.owner ?? ''), r.duty, r.by), { at: r.at, by: r.by, duty: r.duty, owner: r.owner ?? null, playbook: r.playbook ?? null, leaseGen: r.leaseGen });
    },
    readState: () => readJson<KitState>(statePath) ?? { unreachable: {}, excluded: [] },
    writeState: s => writeJsonAtomic(statePath, s),
    readText: rel => repoText(rel),
    knowhow(owner) {
      const parts = [repoText(`graphs/loop-agents/${owner}/knowhow.md`), ...['seed.md', 'learned.md'].map(f => { const p = join(agentHomeOf(stateRoot, owner), 'knowhow', f); return existsSync(p) ? readFileSync(p, 'utf8') : null; })].filter((x): x is string => !!x);
      return parts.length ? parts.join('\n\n') : null;
    },
    brief: (owner, duty, text) => { const p = join(homeoRoot(stateRoot), 'briefs', `${owner}.${duty}.md`); mkdirSync(join(homeoRoot(stateRoot), 'briefs'), { recursive: true }); writeFileSync(p, text); },
    retiredHosts(now) {
      const { readRetiredPlacementHosts } = require('../../resource-ledger/host-registry.js') as typeof import('../../resource-ledger/host-registry.js');
      return readRetiredPlacementHosts(stateRoot, now);
    },
    prescriptions() { const q = prescriptionQueue(); if (!q) return []; const r = readQueue(q, stateRoot, stateRoot, Date.now()); return r.why === 'ok' ? r.open : []; }, // unmeasured → act on nothing (the duty reads unmeasured)
    consume(row, r) { const q = prescriptionQueue(); if (q) appendJsonl(observePath(q.consumed, stateRoot, stateRoot), { [q.id]: row[q.id], host: row.host ?? row.target ?? null, agent: row.agent ?? null, action: row.action ?? row.hygiene_class ?? row.sign ?? null, executed: r.executed, by: r.by, trail: r.trail.slice(0, 20), at: r.at, ...(r.owner ? { owner: r.owner } : {}), ...(r.before !== undefined ? { before: r.before, after: r.after } : {}) }); },
  };
}

/** Where a duty playbook's completion fact lives (agent.yaml observes `{state}/homeostasis/duty-facts/<owner>.<duty>.<BY>.json`). */
export function dutyFactPath(stateRoot: string, owner: string, duty: string, by: string): string {
  return join(homeoRoot(stateRoot), 'duty-facts', `${owner.toLowerCase()}.${duty}.${by.toUpperCase()}.json`);
}

/** A seat's own pulse: the newest mail it sent (read-only store) · null = none / unreadable. */
export function seatMailPulse(stateRoot: string, seat: string): string | null {
  try {
    const { openMsgStoreReadOnly } = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
    const store = openMsgStoreReadOnly(join(stateRoot, 'msg', 'messages.db'));
    try { return (store.db.query('SELECT created_at AS at FROM msg_messages WHERE sender = ? ORDER BY id DESC LIMIT 1').get(seat) as { at: string | null } | undefined)?.at ?? null; }
    finally { try { store.db.close(); } catch { /* closed */ } }
  } catch { return null; }
}

/** The prescription queue of graphs/policies/homeostasis.yaml (null = not configured). */
export function prescriptionQueue(): Extract<import('./spec.js').Observe, { kind: 'queue' }> | null {
  try {
    const raw = (require('./spec.js') as typeof import('./spec.js')).readKitPolicyRaw().prescriptions as { file?: unknown; consumed?: unknown; id?: unknown } | undefined;
    if (!raw || typeof raw.file !== 'string' || typeof raw.consumed !== 'string') return null;
    return { kind: 'queue', file: raw.file, consumed: raw.consumed, id: typeof raw.id === 'string' ? raw.id : 'finding', deadline: 'deadline' };
  } catch { return null; }
}

/** Run one duty's playbook under the single-writer lease (the owner's own trigger and the deputy both come through here). */
export function runDutyPlaybook(agent: string, dutyId: string, by: string, degraded: boolean, stateRoot = liveStateRoot(), ports?: KitPorts): { lease: string; result: ReturnType<typeof runPlaybook> | null } {
  const { spec, errors } = loadAgentHomeostasis(agent);
  const duty = spec?.duties.find(d => d.id === dutyId);
  if (!spec || !duty) throw new Error(`${agent}/${dutyId}: no such homeostasis duty${errors.length ? ` — ${errors[0]}` : ''}`);
  const now = new Date();
  const l = acquireLease(leaseDir(stateRoot), `${agent}.${dutyId}`, by, spec.ladder.leaseMin, now);
  if (!l.ok) { appendJsonl(join(homeoRoot(stateRoot), 'emergency.jsonl'), { at: now.toISOString(), kind: 'playbook-yielded', duty: dutyId, owner: agent, by, holder: l.holder }); return { lease: `held by ${l.holder}`, result: null }; }
  let succeeded = false;
  try {
    const result = runPlaybook(duty.playbook, duty.recipe, ports ?? kitPorts(stateRoot, spec.escalation.digestTo), { by, degraded, forbidArgv: spec.forbidArgv, owner: agent, duty: dutyId, leaseGen: degraded ? l.gen : undefined });
    succeeded = result.failed.length === 0;
    return { lease: `gen ${l.gen}`, result };
  } finally {
    // A failed deputy execution must leave the duty available for a retry.
    if (!degraded || !succeeded) releaseLease(leaseDir(stateRoot), `${agent}.${dutyId}`, by, l.gen);
  }
}

// ── outer ports ───────────────────────────────────────────────────────────────────────────────────────────────────────────
export function outerPorts(stateRoot = liveStateRoot(), policy: KitPolicy, doorSpawn: typeof spawnDoor = spawnDoor, opts?: { allowSimInner?: boolean }): OuterPorts {
  const ladderPath = join(homeoRoot(stateRoot), 'ladder.json');
  const dutyStatePath = join(homeoRoot(stateRoot), 'outer-duties.json');
  const specs = new Map<string, HomeostasisSpec | null>();
  const specOf = (id: string) => { if (!specs.has(id)) specs.set(id, loadAgentHomeostasis(id).spec); return specs.get(id)!; };
  const pidPath = (id: string) => join(homeoRoot(stateRoot), 'inner', `${id}.pid`);
  const isInnerPid = (id: string, pid: number) => alive(pid) && cmdline(pid).includes('homeostasis') && cmdline(pid).includes(id);
  const syncPause = (ms: number): void => {
    try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* noop */ }
  };
  const drainPid = (id: string, pid: number): boolean => {
    if (!isInnerPid(id, pid)) return false;
    try { process.kill(pid, 'SIGTERM'); } catch { return !alive(pid); }
    const deadline = Date.now() + 2500;
    while (alive(pid) && Date.now() < deadline) syncPause(25);
    if (!alive(pid)) return true;
    try { process.kill(pid, 'SIGKILL'); } catch { return !alive(pid); }
    return true;
  };
  return {
    now: () => new Date(),
    spec: specOf,
    fact: (id, o) => readFact(o, stateRoot, agentHomeOf(stateRoot, id), Date.now(), specOf(id)?.skewToleranceMin ?? 5),
    heartbeat: id => readJson<Heartbeat>(heartbeatPath(stateRoot, id)),
    currentBuild: () => liveInstallProbe(REPO)?.installed()?.id ?? null,
    innerPid: id => { const n = Number((existsSync(pidPath(id)) ? readFileSync(pidPath(id), 'utf8') : '').trim()); return Number.isInteger(n) && n > 0 ? n : null; },
    isInner: isInnerPid,
    drainInner: drainPid,
    kill: pid => { try { process.kill(pid, 'SIGKILL'); return true; } catch { return false; } },
    spawnInner: id => doorSpawn(
      opts?.allowSimInner ? ['loop', 'homeostasis', 'inner', id, '--allow-sim'] : ['loop', 'homeostasis', 'inner', id],
      stateRoot,
      `${id}-inner-spawn`,
      undefined,
      elnArgv,
      opts?.allowSimInner ? { allowSim: true } : undefined,
    ),
    reportIncident(row) {
      try {
        const inc = require('../incident/index.js') as typeof import('../incident/index.js');
        const live = require('../incident/live.js') as typeof import('../incident/live.js');
        const io = live.liveIncidentIo(stateRoot, live.msgStoreMail('HOMEOSTASIS'));
        if (!io) return;
        if (row.resolved) inc.resolve(io, row.key, { by: 'HOMEOSTASIS', why: row.detail }, new Date());
        else inc.raise(io, { key: row.key, owner: row.owner, severity: 'P1', detail: row.detail, by: 'HOMEOSTASIS', ...(row.antigen ? { extra: { antigen: row.antigen } } : {}) }, new Date());
      } catch { /* incident ledger write is best-effort */ }
    },
    door: argv => doorSpawn(argv, stateRoot, 'outer', argv[0] === 'loop' && argv[1] === 'guardian' && argv[2] === 'pulse'
      ? (require('../guardian-pulse/pulse-turn.js') as typeof import('../guardian-pulse/pulse-turn.js')).pulseRunMaxSec(stateRoot)
      : undefined),
    readLadder: () => readJson<Record<string, LadderState>>(ladderPath) ?? {},
    writeLadder: s => writeJsonAtomic(ladderPath, s),
    acquire: (key, holder, ttl) => acquireLease(leaseDir(stateRoot), key, holder, ttl, new Date()),
    renew: (key, holder, gen, ttl) => renewLease(leaseDir(stateRoot), key, holder, gen, ttl, new Date()),
    release: (key, holder, gen) => releaseLease(leaseDir(stateRoot), key, holder, gen),
    playbook: (owner, duty, by, degraded, spec, onStep) => {
      const k = kitPorts(stateRoot, spec.escalation.digestTo, policy.emergency.cardRepeatMin);
      return runPlaybook(duty.playbook, duty.recipe, onStep ? { ...k, row: r => { k.row(r); onStep(); } } : k, { by, degraded, forbidArgv: spec.forbidArgv, owner, duty: duty.id });
    },
    card: (key, line, repeat) => sendCard(stateRoot, key, line, repeat, new Date(), 'COS'),
    digest: () => { /* sendCard already wrote the COS digest row */ },
    record: (agent, kind, subject, why, extra) => recordRung(stateRoot, specOf(agent), agent, kind, subject, why, extra, new Date()),
    facts(agent, rows: readonly DutyRow[], at) {
      const prev = readJson<Record<string, Array<{ id: string; state: DutyRow['state'] }>>>(dutyStatePath) ?? {};
      emitDutyFacts(stateRoot, agent, 'outer', prev[agent] ?? [], rows, at);
      prev[agent] = rows.map(r => ({ id: r.id, state: r.state })); writeJsonAtomic(dutyStatePath, prev);
    },
    outerBeat: (as, at, summary) => writeJsonAtomic(join(homeoRoot(stateRoot), 'outer', `${as.toUpperCase()}.json`), { as, at, summary }),
    peerProgress: as => { const r = reconcileNotifyLiveness(stateRoot, as, new Date()); return r.state === 'UP' ? new Date(r.progress).toISOString() : null; },
    peerBeat: as => readJson<{ at: string }>(join(homeoRoot(stateRoot), 'outer', `${as.toUpperCase()}.json`))?.at ?? null,
    address: id => specOf(id)?.address ?? id.toUpperCase(),
    readMarks: as => readJson<Record<string, string>>(join(homeoRoot(stateRoot), 'outer-marks', `${as}.json`)) ?? {},
    writeMarks: (as, m) => writeJsonAtomic(join(homeoRoot(stateRoot), 'outer-marks', `${as}.json`), m),
    finding: row => { appendJsonl(join(homeoRoot(stateRoot), 'findings.jsonl'), row); digestRow(stateRoot, row.to, `[homeostasis finding · ${row.event}] ${row.line}`, new Date(row.at)); },
    seatPulse: seat => seatMailPulse(stateRoot, seat),
    triggerRegistered(id) {
      const spec = specOf(id); if (!spec) return null;
      try {
        const { triggerRegistryPath, listTriggers } = require('../../loops/trigger-registry.js') as typeof import('../../loops/trigger-registry.js');
        const { Database } = require('bun:sqlite') as typeof import('bun:sqlite');
        const db = new Database(triggerRegistryPath(stateRoot), { readonly: true });
        try { try { db.exec('PRAGMA busy_timeout = 3000'); } catch { /* old sqlite */ } return listTriggers(db).some(r => r.graphId === spec.trigger && r.stage !== 'retired'); } finally { db.close(); }
      } catch { return null; }
    },
  };
}

export const homeDir = homedir;
