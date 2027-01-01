import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { fanoutCard, type DeviceReceipt } from './fanout-receipts.js';
import { runSideBySide } from './multi-os/side-by-side.js';
import { gatherTables } from './multi-os/gather-tables.js';
import { prlVmLock, type PrlRun, type CarrierSh } from '../land-graph/win-scenario-prlctl-transport.js';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../kit/ops-values/reader.js';
import type { OutputCardStatus } from './output-card-types.js';
import { openOfficeRun, type OfficeTarget } from '../office/stop-all.js';
import { HAND_HELD_CARD, handHold } from '../browser-shared/hand-hold.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { DEFAULT_CLONE_STORAGE } from '../kit/resource-facts/defaults.js';

export const OFFICE_FANOUT_JOB = 'office-fanout' as const;
export interface OfficePC { id: string; tags: readonly string[] }
export interface OfficeStep { layer: 'ps' | 'com' | 'cim' | 'screen'; task: string; readOnly?: boolean }
export interface OfficeJob { kind: typeof OFFICE_FANOUT_JOB; targetTags: string[]; task: string; table?: { parts: readonly string[]; csv: string; xlsx: string } }
export interface OfficeResult { status: OutputCardStatus; reason: string; screenshots?: readonly string[]; file?: string | null; part?: string }
export interface OfficeReceipt {
  kind: typeof OFFICE_FANOUT_JOB;
  status: OutputCardStatus;
  success: string[];
  failures: { pc: string; status: OutputCardStatus; reason: string; retrySafe?: boolean }[];
  /** Setup failed before the ledger could identify individual PCs. */
  setupFailure?: { reason: string; retrySafe: boolean };
  screenshots: { pc: string; ref: string }[];
  deviceReceipts?: DeviceReceipt[];
  /** Self-contained table page, when a table was gathered successfully. */
  pageHtml?: string;
}
export interface OfficePolicy { throttleLimit: number; maxTargets: number; maxSteps: number; perPcTimeoutMs?: number; stopPollMs?: number }
export function officePolicy(): Required<OfficePolicy> {
  const raw = parse(readFileSync(join(policiesDir(), 'office-fanout.yaml'), 'utf8'));
  const result = {} as Required<OfficePolicy>;
  for (const key of ['throttleLimit', 'maxTargets', 'maxSteps', 'perPcTimeoutMs', 'stopPollMs'] as const) {
    if (!Number.isSafeInteger(raw?.[key]) || !Number.isSafeInteger(raw?.limits?.[key]) || raw.limits[key] < 1)
      throw Error('Invalid office fan-out policy');
    result[key] = Math.max(1, Math.min(raw[key], raw.limits[key]));
  }
  return result;
}
/** Host-owned ports; no credentials, transport endpoints or execution policy from task text.
 * Sub-captain owns JEA / HTTPS or Kerberos and doctor-installed PS7 / PS5.1 fallback.
 * Remote act must retain the per-command Skydive supervisor and stop latch.
 */
export interface OfficeHost {
  readonly owner: string;
  /** Transport-backed stop and reconnect operations, one per selected PC. */
  target(pc: OfficePC): OfficeTarget;
  ledger(signal?: AbortSignal): Promise<readonly OfficePC[]>;
  plan(task: string, signal?: AbortSignal): Promise<readonly OfficeStep[]>;
  subCaptain(pc: OfficePC, step: OfficeStep, options: { throttleLimit: number; signal: AbortSignal }): Promise<OfficeResult>;
  screenAdmission(pc: OfficePC, signal?: AbortSignal): Promise<'allow' | 'stopped' | 'needs-human'>;
  remoteAct(pc: OfficePC, step: OfficeStep, signal: AbortSignal): Promise<OfficeResult>;
  stopped(): boolean;
  /** Where the person's stop is kept; this computer's own folder when left out. */
  readonly stateRoot?: string;
  guests?: { fits(): number; owned(pc: OfficePC): boolean; lock: { run: PrlRun; sh: CarrierSh; dir: string; ttlSec: number }; wake(pc: OfficePC): Promise<boolean>; sleep(pc: OfficePC): Promise<boolean | { restoreFailed: true }>; combine(files: readonly { pc: string; file: string }[]): Promise<string> };
  /** Persist the sole summary receipt and deliver its summary card; never stream per-PC activity. */
  publish(receipt: OfficeReceipt, card: { title: string; result: string }): Promise<void>;
}

/** Use the existing carrier-wide clone-places location, rather than a login's home directory.
 * A retained lock requires a person to verify restoration; it is never expired blindly. */
function reserveOfficeCarrier(lock: NonNullable<OfficeHost['guests']>['lock']):
  { ok: true; release(): boolean } | { ok: false; reason: string } {
  const token = randomUUID();
  try {
    const quote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
    const parent = quote(dirname(DEFAULT_CLONE_STORAGE.places));
    const dir = quote(join(dirname(DEFAULT_CLONE_STORAGE.places), 'office-carrier'));
    const answer = lock.sh(`mkdir -p ${parent} || exit 1\nif mkdir ${dir} 2>/dev/null; then printf %s ${token} > ${dir}/owner || exit 1; echo got; elif [ -d ${dir} ]; then echo busy; else exit 1; fi`);
    const word = answer.stdout.trim();
    if (answer.status !== 0 || (word !== 'got' && word !== 'busy')) return { ok: false, reason: 'Carrier reservation unavailable; not started' };
    if (word === 'busy') return { ok: false, reason: 'Carrier busy; not started' };
    return { ok: true, release: () => {
      try { return lock.sh(`[ "$(cat ${dir}/owner 2>/dev/null)" = ${token} ] || exit 1; rm -rf ${dir} || exit 1; [ ! -e ${dir} ]`).status === 0; }
      catch { return false; }
    } };
  } catch { return { ok: false, reason: 'Carrier reservation unavailable; not started' }; }
}

/** The deadline owns the wait, even when an adapter ignores cancellation. */
function deadline(policy: Required<OfficePolicy>, parent: AbortSignal, stopped: () => boolean) {
  const controller = new AbortController();
  const stop = () => controller.abort('Office job stopped');
  const check = () => { if (parent.aborted || stopped()) stop(); };
  parent.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(() => {
    check();
    if (!controller.signal.aborted) controller.abort('PC did not answer before deadline');
  }, policy.perPcTimeoutMs);
  // A bounded per-call watcher, never a resident scheduler.
  let poll: ReturnType<typeof setTimeout> | undefined;
  const watch = () => {
    check();
    if (!controller.signal.aborted) poll = setTimeout(watch, policy.stopPollMs);
  };
  watch();
  check();
  return {
    signal: controller.signal,
    async wait<T>(work: () => Promise<T>): Promise<T> {
      check();
      controller.signal.throwIfAborted();
      let onAbort: () => void = () => {};
      const aborted = new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(controller.signal.reason);
        controller.signal.addEventListener('abort', onAbort, { once: true });
      });
      try {
        const value = await Promise.race([Promise.resolve().then(() => {
          controller.signal.throwIfAborted();
          return work();
        }), aborted]);
        check();
        controller.signal.throwIfAborted();
        return value;
      } finally { controller.signal.removeEventListener('abort', onAbort); }
    },
    close() {
      clearTimeout(timer); clearTimeout(poll);
      parent.removeEventListener('abort', stop);
    },
  };
}

/** Real job entry point. Observe: receipt; judge: explicit step outcomes and admission;
 * recover: retain per-PC failure reasons for targeted retry / human handoff, never retry side effects blindly.
 * Unlanded transports are required host ports, not successful stubs. No process is spawned here.
 */
export async function runOfficeJob(job: OfficeJob, host: OfficeHost, signal = new AbortController().signal, limit?: number) {
  const policy = officePolicy();
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) throw Error('Invalid concurrency limit');
  if (job.kind !== OFFICE_FANOUT_JOB || typeof job.task !== 'string' || !job.task.trim() ||
      !Array.isArray(job.targetTags) || !job.targetTags.length ||
      job.targetTags.some(t => typeof t !== 'string' || !t.trim())) throw Error('Task and ledger tags are required');
  // Snapshot caller input and ledger before any side effects.
  const tags = [...new Set(job.targetTags)];
  const task = job.task;
  let officeStopped = false;
  // The person's stop of this computer holds here too, also one made by another program.
  const root = host.stateRoot ?? effectiveInstanceRoot(), held = () => handHold(root).held;
  const stopped = () => officeStopped || signal.aborted || host.stopped() || held();
  const read = deadline(policy, signal, stopped);
  let ledger: readonly OfficePC[];
  try { ledger = structuredClone(await read.wait(() => host.ledger(read.signal))); }
  catch {
    const reason = held() ? HAND_HELD_CARD : read.signal.aborted ? String(read.signal.reason) : 'Office ledger could not be read';
    const receipt: OfficeReceipt = { kind: OFFICE_FANOUT_JOB, status: stopped() ? 'needs-human' : 'failed', success: [], failures: [],
      screenshots: [], setupFailure: { reason, retrySafe: true } };
    await host.publish(receipt, { title: 'Office fan-out', result: reason });
    return receipt;
  } finally { read.close(); }
  if (tags.some(tag => !ledger.some(pc => pc.tags.includes(tag)))) throw Error('Unknown target tag');
  const targets = ledger.filter(pc => tags.some(tag => pc.tags.includes(tag)));
  if (!targets.length || targets.length > policy.maxTargets || new Set(targets.map(pc => pc.id)).size !== targets.length)
    throw Error('Invalid office target set');
  const planning = deadline(policy, signal, stopped);
  let plan: readonly OfficeStep[];
  try { plan = structuredClone(await planning.wait(() => host.plan(task, planning.signal))); }
  catch {
    const reason = planning.signal.aborted ? String(planning.signal.reason) : 'Office plan could not be read';
    const receipt: OfficeReceipt = { kind: OFFICE_FANOUT_JOB, status: stopped() ? 'needs-human' : 'failed', success: [],
      failures: targets.map(pc => ({ pc: pc.id, status: stopped() ? 'needs-human' : 'failed', reason, retrySafe: true })), screenshots: [] };
    await host.publish(receipt, { title: 'Office fan-out', result: reason });
    return receipt;
  } finally { planning.close(); }
  if (!plan.length || plan.length > policy.maxSteps || plan.some(s =>
    !['ps', 'com', 'cim', 'screen'].includes(s.layer) || typeof s.task !== 'string' || !s.task.trim()))
    throw Error('Invalid office plan');
  // Preserve dependencies: reject an API step after screen work instead of silently reordering a plan.
  const firstScreen = plan.findIndex(s => s.layer === 'screen');
  if (plan[0]!.layer === 'screen' || (firstScreen >= 0 && plan.slice(firstScreen).some(s => s.layer !== 'screen')))
    throw Error('Office plans require API steps first');
  const officeTargets = targets.map(pc => host.target(pc));
  if (officeTargets.some((target, index) => target.handle !== targets[index]!.id)) throw Error('Office target identity mismatch');
  const officeRun = openOfficeRun(host.owner, officeTargets);
  const runAbort = new AbortController();
  const abortRun = () => { officeStopped = true; runAbort.abort('Office job stopped'); };
  officeRun.bind(targets[0]!.id)(bound => bound.addEventListener('abort', abortRun, { once: true }));
  const abortParent = () => runAbort.abort(signal.reason);
  signal.addEventListener('abort', abortParent, { once: true });
  if (signal.aborted) abortParent();
  try {
  const rows: { pc: string; result: OfficeResult; screenshots: string[]; retrySafe: boolean }[] = new Array(targets.length);
  let next = 0;
  async function execute(index: number) {
      const pc = targets[index]!;
      const screenshots: string[] = [];
      let result: OfficeResult = { status: 'done', reason: 'Completed' };
      let retrySafe = true;
      const pcDeadline = deadline(policy, runAbort.signal, stopped);
      const dispatch = <T>(work: () => Promise<T>): Promise<T> => {
        let promise: Promise<T> | undefined;
        if (!officeRun.bind(pc.id)(() => { promise = work(); })) throw Error('Office job stopped');
        return promise!;
      };
      try {
        for (const step of plan) {
          if (stopped()) { result = { status: 'needs-human', reason: 'Office job stopped' }; break; }
          if (step.layer === 'screen') {
            retrySafe = false;
            const admission = await pcDeadline.wait(() => host.screenAdmission(pc, pcDeadline.signal));
            if (admission !== 'allow' || stopped()) {
              result = { status: 'needs-human', reason: admission === 'needs-human'
                ? 'UAC or secure desktop requires a person' : 'Screen action stopped' };
              break;
            }
            result = await pcDeadline.wait(() => dispatch(() => host.remoteAct(pc, step, pcDeadline.signal)));
          } else {
            retrySafe &&= step.readOnly === true;
            result = await pcDeadline.wait(() => dispatch(() => host.subCaptain(pc, step, {
              throttleLimit: policy.throttleLimit, signal: pcDeadline.signal,
            })));
          }
          if (!result || !['done', 'failed', 'needs-human'].includes(result.status) || typeof result.reason !== 'string')
            throw Error('Invalid adapter result');
          screenshots.push(...(result.screenshots ?? []));
          if (result.status !== 'done') break;
        }
      } catch (error) {
        result = { status: stopped() ? 'needs-human' : 'failed',
          reason: pcDeadline.signal.aborted ? `${pcDeadline.signal.reason}${retrySafe ? '' : '; outcome unknown'}`
            : error instanceof Error ? error.message : 'Adapter failed' };
      }
      finally { pcDeadline.close(); }
      rows[index] = { pc: pc.id, result, screenshots, retrySafe };
      return result;
  }
  let guestSummary: string | undefined;
  let pageHtml: string | undefined;
  if (host.guests) {
    const guests = host.guests;
    const locks = new Map<string, () => void>();
    const failures = new Map<string, string>();
    const pcs = new Map(targets.map(pc => [pc.id, pc]));
    const carrier = reserveOfficeCarrier(guests.lock);
    if (!carrier.ok) for (const pc of targets) failures.set(pc.id, carrier.reason);
    const output = await runSideBySide(targets.map(pc => ({ guest: pc.id, label: pc.id })), {
      fits: () => !carrier.ok ? 0 : Math.min(policy.throttleLimit, limit ?? policy.throttleLimit, guests.fits()),
      stopped,
      async wake(id) {
        const pc = pcs.get(id)!;
        if (!guests.owned(pc)) { failures.set(id, 'Guest is not owned'); return false; }
        const lock = prlVmLock({ vm: id }, guests.lock);
        if ('reason' in lock) { failures.set(id, lock.reason); return false; }
        locks.set(id, lock.unlock);
        return guests.wake(pc);
      },
      async work(job, _signal) {
        const result = await execute(targets.findIndex(pc => pc.id === job.guest));
        if (result.status === 'done' && !result.file) return { status: 'failed', why: 'Result file missing', file: null };
        return { status: result.status, why: result.reason, file: result.file ?? null };
      },
      async sleep(id) {
        const unlock = locks.get(id);
        if (!unlock) return true;
        // Not a wait: this puts the virtual PC back to sleep.
        const slept = await guests.sleep(pcs.get(id)!);
        if (typeof slept === 'object' && slept.restoreFailed) failures.set(id, 'Could not restore guest snapshot');
        if (slept === true) { locks.delete(id); unlock(); }
        return slept === true;
      },
    });
    for (let i = 0; i < targets.length; i++) {
      const r = output.results[i]!;
      if (r.status !== 'done') rows[i] = { pc: r.guest, result: { status: r.status === 'stopped' ? 'needs-human' : r.status, reason: failures.get(r.guest) ?? r.why }, screenshots: rows[i]?.screenshots ?? [], retrySafe: false };
    }
    if (carrier.ok && locks.size === 0 && !carrier.release())
      rows.push({ pc: 'Summary', result: { status: 'needs-human', reason: 'Could not release carrier reservation' }, screenshots: [], retrySafe: false });
    const files = output.results.filter(r => r.status === 'done' && r.file !== null).map(r => ({ pc: r.guest, file: r.file! }));
    if (stopped() || !carrier.ok) guestSummary = `${output.say}. Combining stopped`;
    else try {
      const missing = output.results.filter(r => r.status !== 'done' || r.file === null).map(r => r.label);
      if (job.table) {
        const parts = output.results.filter(r => r.status === 'done' && r.file !== null).map(r => {
          const result = rows.find(row => row.pc === r.guest)?.result;
          if (!result?.part) throw Error(`Part identity missing for ${r.guest}`);
          return { part: result.part, pc: r.guest, file: r.file! };
        });
        const gathered = gatherTables(job.table.parts, parts, job.table);
        pageHtml = gathered.pageHtml;
        guestSummary = `${output.say}. CSV: ${gathered.csv}; XLSX: ${gathered.xlsx}. ${gathered.summary}`;
      } else {
        guestSummary = `${output.say}. ${await guests.combine(files)}. Result files available: ${files.length} of ${targets.length} PCs` +
          (missing.length ? `; incomplete; missing: ${missing.join(', ')}` : '');
      }
    }
    catch {
      guestSummary = `${output.say}. Could not combine the available files`;
      rows.push({ pc: 'Summary', result: { status: 'failed', reason: 'Could not combine the available files' }, screenshots: [], retrySafe: false });
    }
  } else {
    async function worker() { while (next < targets.length) await execute(next++); }
    await Promise.all(Array.from({ length: Math.min(policy.throttleLimit, limit ?? policy.throttleLimit, targets.length) }, worker));
  }
  const failures = rows.filter(r => r.result.status !== 'done').map(r => ({ pc: r.pc, status: r.result.status, reason: r.result.reason, retrySafe: r.retrySafe }));
  const run = randomUUID();
  const at = new Date().toISOString();
  const card = fanoutCard(targets.map(pc => pc.id), rows.map(row => ({
    device: row.pc, status: row.result.reason.startsWith('PC did not answer before deadline') ? 'no-answer' : row.result.status, run, at,
  })));
  const receipt: OfficeReceipt = {
    kind: OFFICE_FANOUT_JOB,
    status: failures.some(r => r.status === 'needs-human') ? 'needs-human' : failures.length || card.status !== 'done' ? 'failed' : 'done',
    success: rows.filter(r => r.result.status === 'done').map(r => r.pc), failures,
    screenshots: rows.flatMap(r => r.screenshots.map(ref => ({ pc: r.pc, ref }))),
    deviceReceipts: card.rows,
    ...(pageHtml === undefined ? {} : { pageHtml }),
  };
  await host.publish(receipt, {
    title: 'Office fan-out',
    result: (guestSummary ? `${guestSummary}. ` : '') + card.line + ` Success: ${receipt.success.join(', ') || 'none'}.` +
      (failures.length ? ` Attention: ${failures.map(r => `${r.pc}: ${r.reason}`).join('; ')}.` : ''),
  });
  return receipt;
  } finally {
    signal.removeEventListener('abort', abortParent);
    officeRun.close();
  }
}
