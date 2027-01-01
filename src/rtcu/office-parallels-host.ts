// WINGRID-RUN-DOOR — the Parallels host of OFFICE-FANOUT-JOB: `eln win office run "<task>"` reaches
// runOfficeJob through these ports. The ledger is the office journal's prepared members (the roster
// helper below), steps go by the existing guest transport while the fan-out engine holds each
// member's carrier lock, wake and sleep are plain prlctl, the stop is the general latch of the
// office run, and the sole receipt lands in the office state folder.
// Host-owned ports; the task text never contributes credentials, transport endpoints or
// execution policy (OfficeHost contract, office-fanout-job.ts).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { carrierSh, guest, prlLockOwnerRef, prlTarget, vmUuid, type CarrierSh } from '../land-graph/win-scenario-prlctl-transport.js';
import { runnerPolicy } from '../land-graph/win-receipt-runner-policy.js';
import type { OfficeDeps, OfficeMember } from '../land-graph/win-office.js';
import { debug } from '../debug/log.js';
import type { OfficeHost, OfficePC, OfficeReceipt, OfficeResult, OfficeStep } from './office-fanout-job.js';

/** Read only the office's durable roster, and bind every prepared member to its recorded VM UUID. */
export function preparedOfficeMembers(carrier: string, deps: OfficeDeps): OfficeMember[] {
  prlTarget({ prlHost: carrier, prlVm: deps.base, prlSnapshot: deps.policy.snapshot });
  let journal: { carrier?: unknown; base?: unknown; members?: unknown };
  try { journal = JSON.parse(readFileSync(join(deps.root, `${carrier}.json`), 'utf8')); }
  catch { throw Error('Office journal missing or unreadable'); }
  if (!journal || journal.carrier !== carrier || journal.base !== deps.base || !Array.isArray(journal.members))
    throw Error('Invalid office journal');
  const members = journal.members as OfficeMember[];
  const prepared = members.filter(m => m?.phase === 'prepared');
  if (!prepared.length) throw Error('No prepared office members');
  const baseId = vmUuid(deps.run, deps.base);
  if (!baseId) throw Error('Base VM identity unknown');
  const names = new Set<string>(), ids = new Set<string>();
  for (const member of prepared) {
    if (typeof member.name !== 'string' || member.name === deps.base || member.error || member.deleting || member.deleted ||
        typeof member.uuid !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(member.uuid))
      throw Error('Invalid prepared office member');
    prlTarget({ prlHost: carrier, prlVm: member.name, prlSnapshot: deps.policy.snapshot });
    if (member.uuid === baseId || names.has(member.name) || ids.has(member.uuid)) throw Error('Invalid prepared office identity');
    if (vmUuid(deps.run, member.uuid) !== member.uuid) throw Error('Prepared office VM identity unknown');
    names.add(member.name); ids.add(member.uuid);
  }
  return prepared.map(member => ({ ...member }));
}

export interface OfficeParallelsHostOptions {
  /** Carrier shell for the per-member locks; the live CLI uses the real carrier shell. */
  readonly sh?: CarrierSh;
  /** Where the person's stop is kept; left out for the live CLI (the engine's own default applies). */
  readonly stateRoot?: string;
  /** Where collected result files land; defaults to the office state folder's `results`. */
  readonly resultsDir?: string;
}

/** The Parallels host of the office: journal ledger, guest-transport steps, prlctl wake/sleep. */
export function officeParallelsHost(carrier: string, deps: OfficeDeps, options: OfficeParallelsHostOptions = {}): OfficeHost {
  const prl = runnerPolicy().prl;
  const sh = options.sh ?? carrierSh(carrier);
  // One latch for the whole office run: a stop acknowledged on any PC ends dispatch everywhere.
  let latched = false;
  const vmState = (id: string): string => {
    const answer = deps.run(['status', id], deps.policy.timeout_ms);
    if (answer.status !== 0 || answer.timedOut) return 'unknown';
    return answer.stdout.trim().split(/\s+/).at(-1) ?? 'unknown';
  };
  return {
    owner: prlLockOwnerRef(),
    target(pc: OfficePC) {
      return {
        handle: pc.id,
        // Each step is one complete guest call, so a stop between steps is acknowledged at once;
        // the engine's epoch refuses every later dispatch of this run.
        async stopInputs() { latched = true; return true; },
        async cancelJobs() { latched = true; return true; },
        onReconnect: () => () => {},
      };
    },
    async ledger(): Promise<readonly OfficePC[]> {
      return preparedOfficeMembers(carrier, deps).map(m => ({ id: m.uuid as string, tags: [m.name as string, 'office'] }));
    },
    async plan(task: string): Promise<readonly OfficeStep[]> {
      const text = String(task ?? '').trim();
      if (!text) throw Error('Office task is empty');
      // One host-owned PowerShell step; the task text never adds credentials or policy.
      return [{ layer: 'ps', task: text }];
    },
    async subCaptain(pc: OfficePC, step: OfficeStep): Promise<OfficeResult> {
      const g = guest(deps.run, pc.id, deps.policy.timeout_ms, undefined, { settle: prl.ready_settle });
      try {
        await g.ready(deps.policy.ready_ms);
        g.mkdir();
        // All streams of the step go to one guest file; combine() collects it afterwards.
        // A prlctl exec cannot be interrupted mid-flight — the engine's deadline bounds the wait.
        const body = `$ErrorActionPreference = 'Continue'; & { ${step.task} } *>> (Join-Path ${g.dir} 'result.txt'); ` +
          `if (-not (Test-Path -LiteralPath (Join-Path ${g.dir} 'result.txt'))) { exit 1 }`;
        g.exec(body);
        return { status: 'done', reason: 'Step completed; result file written', file: g.id };
      } catch (error) {
        return { status: 'failed', reason: error instanceof Error ? error.message : 'Guest step failed' };
      }
    },
    async screenAdmission(): Promise<'allow' | 'stopped' | 'needs-human'> {
      // No screen step is ever planned by this host; admitting one would need a person.
      return 'needs-human';
    },
    async remoteAct(): Promise<OfficeResult> {
      throw Error('Screen steps are not part of this office host');
    },
    stopped() { return latched; },
    ...(options.stateRoot === undefined ? {} : { stateRoot: options.stateRoot }),
    guests: {
      fits: () => Math.max(0, Math.floor(deps.freeGb() / deps.policy.per_vm_gb)),
      owned: pc => !!pc.id && preparedOfficeMembers(carrier, deps).some(m => m.uuid === pc.id),
      lock: { run: deps.run, sh, dir: prl.lock_dir, ttlSec: prl.lock_ttl_sec },
      async wake(pc: OfficePC) {
        const state = vmState(pc.id);
        if (state === 'running') return true;
        if (!['stopped', 'suspended', 'paused'].includes(state)) return false;
        const started = deps.run([state === 'stopped' ? 'start' : 'resume', pc.id], deps.policy.timeout_ms);
        if (started.status !== 0 || started.timedOut) return false;
        return vmState(pc.id) === 'running';
      },
      async sleep(pc: OfficePC) {
        const state = vmState(pc.id);
        if (state === 'suspended' || state === 'stopped') return true;
        const slept = deps.run(['suspend', pc.id], deps.policy.timeout_ms);
        if (slept.status !== 0 || slept.timedOut) return { restoreFailed: true } as const;
        const after = vmState(pc.id);
        return after === 'suspended' || after === 'stopped' ? true : { restoreFailed: true } as const;
      },
      async combine(files: readonly { pc: string; file: string }[]) {
        const folder = options.resultsDir ?? join(deps.root, 'results');
        mkdirSync(folder, { recursive: true });
        let collected = 0;
        for (const part of files) {
          try {
            // Same guest session id as the step, so the result file is found in the same folder.
            const id = /^([0-9a-f]{8})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{12})$/i.exec(part.file);
            if (!id) throw Error('Invalid guest session identity');
            const session: `${string}-${string}-${string}-${string}-${string}` = `${id[1]}-${id[2]}-${id[3]}-${id[4]}-${id[5]}`;
            const g = guest(deps.run, part.pc, deps.policy.timeout_ms, session);
            writeFileSync(join(folder, `${part.pc}.txt`), g.get('result.txt'), { mode: 0o600 });
            collected++;
          } catch { /* One unreadable result file must not lose the others. */ }
        }
        return `Result files collected: ${collected} of ${files.length} into ${folder}`;
      },
    },
    async publish(receipt: OfficeReceipt, card: { title: string; result: string }) {
      const folder = join(deps.root, 'runs');
      mkdirSync(folder, { recursive: true });
      const run = receipt.deviceReceipts?.[0]?.run ?? new Date().toISOString().replace(/[:.]/g, '-');
      const path = join(folder, `${run}.json`);
      writeFileSync(path, JSON.stringify({ receipt, card: card.result }, null, 1), { mode: 0o600 });
      debug.log('win.office', 'office-run receipt', { path, status: receipt.status });
    },
  };
}
