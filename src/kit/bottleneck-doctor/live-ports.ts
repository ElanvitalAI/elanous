// Delivery, commitment persistence, and receiver routing ports for the live bottleneck doctor.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { CommitmentLedger } from '../../commitment/ledger.js';
import { appendOnce } from '../../msg/append-once.js';
import { openMsgStore } from '../../msg/msg-store.js';
import { acquireLockSync } from '../../storage/file-lock.js';
import { loadHomeostasisPolicy, msgStoreOf } from '../coord-homeostasis/live.js';
import { loadElanLedgerPolicy, rxRow, rxStatusOf } from '../elan-ledger/index.js';
import { doctorHome, type Episode, type Ports } from './cycle.js';
import { MINUTE, type DoctorPolicy } from './index.js';
import { loadDoctor } from './live-policy.js';
import { sendRx } from './rx-order.js';

export const ADDRESS = 'BOTTLENECK-DOCTOR';

export function receiverTickAge(root: string, tick: string, now: number): number | null {
  try { return (now - statSync(join(root, 'loop-agents', tick)).mtimeMs) / MINUTE; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** The live receiver of a prescription: the owner when its tick is fresh, else the stand-in (ELAN-DETOUR-BY-ROLE minimum). */
export function liveReceiver(root: string, owner: string, policy: DoctorPolicy, now: number): { to: string; detour: string | null } {
  const r = policy.receivers?.[owner];
  if (!r || !policy.stand_in) return { to: owner, detour: null };
  let age: number | null = null;
  try { age = receiverTickAge(root, r.tick, now); } catch { /* detour when the source cannot be read */ }
  return age !== null && age <= r.fresh_min ? { to: owner, detour: null }
    : { to: policy.stand_in, detour: `${owner} tick ${age === null ? 'missing' : `${Math.round(age)} min old`} > ${r.fresh_min} min` };
}

function appendRow(path: string, row: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, JSON.stringify(row) + '\n');
}

/** what closed a verified case: its KPI check, or (BOTTLENECK-DOCTOR-STALE-CAUSE-FU) its own evidence reading 0 for N ticks */
const closeEvidence = (row: Episode): string => row.closed_by === 'symptom-gone'
  ? `symptom-gone: ${row.cause_key} evidence 0 for ${row.symptom_absent ?? 0} ticks (KPI ${row.verify} not required)` : row.verify;

/** The COS tracker rewrites its snapshot under this same lock. Preserve its history and deputy state.
 *  ELAN-V2 RX-LEDGER: the opened row is one kit/elan-ledger Rx (actor · door · due · verify · succession · status) on top of the
 *  doctor's own fields (its readers keep `owner · due_at · state · history`); every state change moves `status` with `state`. */
function persistCos(path: string, episode: Episode, now: number, standIn?: string) {
  const release = acquireLockSync(`${path}.lock`, { breakDeadHolder: true });
  try {
    const rows = readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as {
      id: string; issued_by: string; state: string; status?: string; history: { at: number; event: string; to?: string; evidence?: string }[];
    });
    const { owner, action, due_at, verify, cause_key, id, state } = episode;
    const current = rows.find(row => row.id === id);
    if (!current && state !== 'open') return;
    if (current) {
      if (current.state === state || current.state === 'verified') return;
      if (state === 'ongoing' && current.state !== 'open') return;
      if (state === 'failed' && (current.state === 'handed' || current.state === 'escalated')) return;
      current.state = state; current.status = rxStatusOf(state);
      if (state !== 'failed') current.history.push({ at: now, event: state, ...(state === 'verified' ? { evidence: closeEvidence(episode) } : {}) });
    } else {
      const rx = rxRow({ id, elan: ADDRESS, kpi: episode.metric, symptom: cause_key, actor: owner, door: action, due: due_at, verify: `kpi:${verify}`,
        succession: standIn ? [standIn] : [] }, new Date(now), loadElanLedgerPolicy());
      const opened = { ...rx, id, issued_by: ADDRESS, owner, action, due_at, verify: `kpi:${verify}`, cause_key, state,
        reminders: 0, history: [{ at: now, event: 'open', to: owner }] };
      rows.push(opened);
    }
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, rows.map(row => JSON.stringify(row) + '\n').join(''));
    renameSync(tmp, path);
  } finally { release(); }
}

const policyOf = (): DoctorPolicy => loadDoctor().policy; // the repo's policy (never the state root)

export function livePorts(root: string, now: number): Ports {
  const cos = join(root, 'cos', 'prescriptions.jsonl');
  const homeostasis = loadHomeostasisPolicy();
  const guardian = join(root, homeostasis.ledger);
  const commitments = new CommitmentLedger({ root: join(root, 'commitments'), now: () => new Date(now) });
  const receiver = (owner: string, policy = policyOf()) => liveReceiver(root, owner, policy, now);
  const notify: Ports['notice'] = (key, to, body, note) => {
    mkdirSync(dirname(msgStoreOf(root)), { recursive: true });
    const store = openMsgStore(msgStoreOf(root));
    try { return appendOnce(store, key, () => ({ from: ADDRESS, to, body, ...note, intent: note?.intent ?? 'info', refs: [key, ...(note?.refs ?? [])] })).mail.to; }
    finally { store.close(); }
  };
  const writeOnce = (path: string, row: Record<string, unknown>, key: string) => {
    if (existsSync(path) && readFileSync(path, 'utf8').split('\n').some(line => line && JSON.parse(line).doctor_event === key)) return;
    appendRow(path, { ...row, doctor_event: key });
  };
  const persist = (row: Episode) => {
    const { owner, action, due_at, verify, cause_key, id, state } = row;
    const at = new Date(now).toISOString();
    const commitment = commitments.list('COS', { sessionId: id })[0];
    if (commitment) {
      if (state === 'verified' && commitment.status === 'open') commitments.markDone('COS', commitment.id, closeEvidence(row));
    } else if (existsSync(cos)) {
      persistCos(cos, row, now, policyOf().stand_in);
    } else if (state === 'open') {
      commitments.add({ seat: 'COS', assignee: owner, sessionId: id, text: action, evidence: cause_key, checkAt: due_at, doneWhen: verify });
    }
    if (row.metric === 'host_load_per_cpu' && state !== 'ongoing') {
      for (const host of row.hosts) {
        const finding = `doctor:${host}:${id}`;
        writeOnce(guardian, { v: 1, finding, key: `doctor:${host}:load`, kind: 'infra', agent: '-', address: '-',
          host, sign: 'load', why: verify, action: homeostasis.infra.classes.load.prescribe,
          restorer: owner, deputy: homeostasis.deputy, openedAt: new Date(row.opened).toISOString(), deadline: due_at, at,
          state: state === 'failed' ? 'escalated' : state, verifyWhy: verify }, `${finding}:${state}`);
      }
    }
  };
  return {
    receiver,
    prescribe(row, policy = policyOf()) {
      persist(row);
      if (!policy.escalation) throw new Error('Missing doctor escalation policy');
      return sendRx(row, policy.escalation, { notice: notify, receiver: owner => receiver(owner, policy) },
        `doctor:prescription:${row.id}`, row.due_at);
    },
    settle: persist,
    // ORG-SUPPLY-UNDER-TC (지시 12-18 13:3x): the TC rung's lever — one TC Rx row (stage-jam family · rx-levers.yaml) addressed to the
    // stage's sub-coordinator; its shared tick door pulls the lever on its next tick (rx-sub-hook) · once per rung episode
    // #47893 r1t m4: a failure is returned with its reason and recorded (tc-lever-failures.jsonl) — the cycle keeps it and retries
    tcLever(row, lever) {
      let r: { ok: true; id: string } | { ok: false; why: string };
      try { const id = writeTcLeverRow(root, row, lever, new Date(now)); r = id ? { ok: true, id } : { ok: false, why: `verify «${row.verify}» is not a machine predicate` }; }
      catch (e) { r = { ok: false, why: (e instanceof Error ? e.message : String(e)).slice(0, 300) }; }
      if (!r.ok) { try { appendFileSync(join(doctorHome(root), 'tc-lever-failures.jsonl'), JSON.stringify({ at: new Date(now).toISOString(), episode: row.id, lever, why: r.why }) + '\n'); } catch { /* the cycle still keeps it pending */ } }
      return r;
    },
    succeed(row) {
      const p = policyOf();
      const to = p.stand_in ?? 'COS';
      notify(`doctor:succession:${row.id}`, to, `[succession · due ${row.due_at} passed · ${row.owner} did not close it]\n${row.action}\nVerify ${row.verify}\nCause ${row.cause_key}${row.cause_reason ? ` · ${row.cause_reason}` : ''}`, { intent: 'request', priority: row.mail_priority });
      notify(`doctor:succession-note:${row.id}`, 'COS', `Succession · ${row.cause_key}: ${row.owner} missed the due ${row.due_at} → ${to}`, { intent: 'info' });
    },
    notice(key, to, body, note) {
      writeOnce(join(doctorHome(root), 'notices.jsonl'), { to, body, reason: to === 'ORG-SENSOR' ? 'ownerless' : key.split(':')[1] }, key);
      return notify(key, to, body, note);
    },
  };
}

/** ORG-SUPPLY-UNDER-TC: one TC Rx row for a TC rung (stage-jam family · the sub's lever answers `cause`) · null = the verify is not a
 *  machine predicate (never a text row). The id carries the rung episode so a retried tick writes no second row. */
export function writeTcLeverRow(root: string, row: Episode, lever: { actor: string; cause: string }, now: Date): string | null {
  const m = /^\s*([a-z0-9_:.-]+)\s*(<=|>=|<|>|==)\s*(-?[0-9.]+)\s*$/iu.exec(row.verify);
  if (!m) return null;
  const el = require('../elan-ledger/index.js') as typeof import('../elan-ledger/index.js');
  const p = el.loadElanLedgerPolicy();
  const id = `tc:stage-jam:${row.stage}:${lever.cause}@${row.id.replace(/[@:]/gu, '_')}`;
  const rx = el.rxRow({ id, elan: 'TC', kpi: m[1]!, symptom: `[bottleneck-doctor rung ${row.rung ?? '?'} → TC lever] ${row.cause_key} at ${row.stage}: ${row.action}`.slice(0, 600),
    actor: lever.actor.toUpperCase(), door: `rx-levers ${lever.actor.toUpperCase()}.${lever.cause}`, due: row.due_at,
    verify: `${m[1]} ${m[2]} ${m[3]}`, succession: ['TC'] }, now, p);
  const path = el.rxPath(root, 'organ', { organ: 'tc' }, p);
  el.appendRxOnce(path, [rx], () => ({ organ: 'tc', unit: `doctor:${row.cause_key}`, since: rx.at, owner: rx.actor }));
  return id;
}
