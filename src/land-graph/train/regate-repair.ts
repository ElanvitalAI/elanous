import { existsSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { submitFailure } from '../../kit/failure-inbox/index.js';
import { writeJsonAtomic } from '../../kit/homeostasis/ledger.js';
import type { Receipt } from '../land-graph.js';
import { contentRed, TSC_STEP } from '../red-receipt.js';
import { fleetHead } from './fleet-lands.js';
import { secondCheck } from './host-environment.js';
import { dropQueueLine, queueDropFile, queueDropReader } from './queue-drop.js';

export interface Repair {
  pr: number;
  head: string;
  cls: string;
  core: string[];
  owner?: string;
  fleet?: boolean;
  /** Actual checking host and prior green receipt, when available. */
  host?: string;
  green?: boolean;
  /** When the train dropped this head for its one check on another server: the repair waits for that answer. */
  secondCheckSince?: string;
}

export function receiptRepair(pr: number, head: string, r: Receipt): Repair | undefined {
  if (r.head !== head || r.reusedFrom || r.disagreeingGreenHost || !r.red) return;
  const failed = r.red.failed.filter(s => s.exit !== 0 && (s.name === TSC_STEP || s.name === 'focused') &&
    contentRed({ red: { failed: [s] }, focusedBaseline: r.focusedBaseline }));
  if (!failed.length) return;
  const core = failed.map(s => `${s.name} exit ${s.exit}`);
  if (failed.some(s => s.name === 'focused')) core.push(...(r.focusedBaseline?.newFailures ?? r.focused));
  try {
    const raw = JSON.parse(readFileSync(join(r.dir, 'receipt.json'), 'utf8'));
    if (raw.pr === pr && raw.head === head && typeof raw.failureTail === 'string') core.push(raw.failureTail);
  } catch { /* the measured steps still identify the failure */ }
  return { pr, head, cls: failed.some(s => s.name === TSC_STEP) ? 'tsc' : 'baseline-failing-focused', core };
}

export function submitRepair({ pr, head, cls, core }: Repair, root: string, now: number) {
  return submitFailure(core[0] || cls, { kind: 'pr', ref: String(pr), head, cls,
    evidence: JSON.stringify(core), by: 'TRAIN' }, root, now);
}

// Keep delivery durable across a busy conductor or a serve restart. Only the handoff retries.
export function regateRepairs(root: string, file: string, queue: Parameters<typeof dropQueueLine>[0],
  ledger: (event: Record<string, unknown>) => void, now: () => number, notice?: { owner: (repair: Repair) => string; send: (owner: string, repairs: Repair[]) => Promise<void> }) {
  const pending = file + '.repairs';
  const drops = queueDropReader(queueDropFile(file), { raw: true });
  async function deliver(path: string) {
    try {
      const repair: Repair = JSON.parse(readFileSync(path, 'utf8'));
      const { pr, head } = repair;
      let { cls, core } = repair;
      const drop = drops().get(pr);
      if (drop && (drop.head !== head || drop.by !== 'TRAIN')) return;
      const since = drop ? (drop.retryEligible ? drop.at : undefined) : repair.secondCheckSince;
      if (!drop && !since) return;
      // The first check ended by its server, not by the pull request: alone it is no reason for a repair.
      const serverFault = repair.green === true && !!repair.host && cls === core[0];
      const notNeeded = (why: string) => { unlinkSync(path); ledger({ event: 'train.repair-not-needed', pr, head, cls, why }); };
      if (since) {
        const second = drop ? secondCheck(root, { pr, head, at: since }, now()) : { said: 'green' as const, why: 'lifted' }; // a green on another server lifted the drop
        if (second.said === 'waiting') return;
        if (second.said === 'green') return notNeeded('green on another server');
        if (serverFault && second.said === 'unmeasured') return notNeeded(`no server measured it: ${second.why}`);
        if (serverFault) { cls = 'regate-failed'; core = [second.why]; }
        else core = [...core, `second check, ${second.said}: ${second.why}`];
      } else if (serverFault) return notNeeded('server fault');
      const row = await submitRepair({ pr, head, cls, core }, root, now());
      unlinkSync(path); // durable inbox owns retries from here
      ledger({ event: row.status !== 'new' ? 'train.repair-goal' : 'train.repair-pending', pr, head, id: row.goalId, cls, why: row.error });
    } catch (error) { ledger({ event: 'train.repair-pending', error: String(error) }); }
  }
  return {
    /** The hand line refused this head as «proof only», or its check found the head's own tests or types red: whoever made it hears it now and once, not when somebody reads the pile (12-31: 45 green PRs waited
     *  4.5 hours in the middle, 53 at the longest). It is left the way the train leaves its own; `flush` of the running train hands it on. */
    tell({ pr, head, cls, core = [] }: Pick<Repair, 'pr' | 'head' | 'cls'> & Partial<Pick<Repair, 'core'>>): boolean {
      const said = drops().get(pr)?.head;
      if (said && head.startsWith(said)) return false;
      const repair: Repair = { pr, head, cls, core, fleet: fleetHead(root, pr, head) };
      const result = dropQueueLine(queue, queueDropFile(file), { pr, head, by: 'TRAIN', why: [cls, core.join(' · ')].filter(Boolean).join(': ') }, () => new Date(now()));
      if (!result) return false; // the queue is being written: the next question tells it
      writeJsonAtomic(join(pending, `${pr}-${head}.json`), repair);
      ledger({ event: 'train.queue-drop', ...result.drop, removed: result.removed, kept: result.kept, from: 'hand line' });
      return true;
    },
    async flush() {
      if (!existsSync(pending)) return;
      const groups = new Map<string, { path: string; repair: Repair }[]>();
      for (const name of readdirSync(pending)) {
        if (!name.endsWith('.json')) continue;
        const path = join(pending, name);
        try {
          const repair: Repair = JSON.parse(readFileSync(path, 'utf8'));
          const drop = drops().get(repair.pr);
          // a green on another server has lifted the drop: the repair that waited for it is taken away as well
          if (!drop && repair.secondCheckSince) { await deliver(path); continue; }
          if (drop?.head !== repair.head || drop.by !== 'TRAIN') continue;
          if (!repair.cls.startsWith('proof only:') || (repair.fleet ?? fleetHead(root, repair.pr, repair.head))) { await deliver(path); continue; }
          if (!repair.owner) { repair.owner = notice?.owner(repair) || 'DSP'; writeJsonAtomic(path, repair); }
          groups.set(repair.owner, [...(groups.get(repair.owner) ?? []), { path, repair }]);
        } catch (error) { ledger({ event: 'train.repair-pending', error: String(error) }); }
      }
      const timesFile = file + '.repair-notice-times';
      let times: Record<string, number> = {};
      try { times = JSON.parse(readFileSync(timesFile, 'utf8')); } catch { /* no previous letters */ }
      for (const [owner, entries] of groups) {
        if (times[owner] !== undefined && now() - times[owner] < 3_600_000) continue;
        try {
          if (!notice) throw Error('Proof-only notice unavailable');
          await notice.send(owner, entries.map(e => e.repair));
          times[owner] = now(); writeJsonAtomic(timesFile, times);
          for (const { path, repair } of entries) {
            unlinkSync(path);
            ledger({ event: 'train.proof-noticed', pr: repair.pr, head: repair.head, reason: repair.cls, owner });
          }
        } catch (error) { ledger({ event: 'train.repair-pending', owner, error: String(error) }); }
      }
    },
    async drop(repair: Repair) {
      const { pr, head, cls } = repair;
      try {
        if (!Number.isSafeInteger(pr) || pr <= 0 || !/^[a-f0-9]{40}$/.test(head)) throw Error('Invalid repair identity');
        const path = join(pending, `${pr}-${head}.json`);
        if (cls.startsWith('proof only:')) {
          repair = { ...repair, fleet: fleetHead(root, pr, head) };
          if (!repair.fleet) repair.owner = notice?.owner(repair) || 'DSP';
        }
        writeJsonAtomic(path, repair);
        const why = repair.core.length ? `${cls}: ${repair.core.join(' · ')}` : cls;
        const result = dropQueueLine(queue, queueDropFile(file), { pr, head, by: 'TRAIN', why, current: true,
          host: repair.host, retryEligible: repair.green === true && !!repair.host }, () => new Date(now()));
        if (!result) {
          ledger({ event: 'train.drop-busy', pr, head });
          return false;
        }
        ledger({ event: 'train.queue-drop', ...result.drop, removed: result.removed, kept: result.kept });
        if (result.drop.retryEligible) writeJsonAtomic(path, { ...repair, secondCheckSince: result.drop.at });
        if (!cls.startsWith('proof only:') || repair.fleet) await deliver(path);
        return true;
      } catch (error) { ledger({ event: 'train.drop-error', pr, head, error: String(error) }); return false; }
    },
  };
}
