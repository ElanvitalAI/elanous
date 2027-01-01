import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { CardStore } from '../../task-cards/card-store.js';
import { withFileLockSync } from '../../storage/file-lock.js';
import type { PlaybookStep, RunRecord, StepEvent } from './types.js';
import { validRunId } from './store.js';

/** Consume completed evidence through the task-card goal interface. Never treat unreadable evidence as a pass. */
export function updateRepairGoal(stateRoot: string, runsRoot: string, current: RunRecord, steps: PlaybookStep[]): void {
  withFileLockSync(join(runsRoot, '.repair.lock'), () => {
    const rows: RunRecord[] = [];
    for (const id of readdirSync(runsRoot).filter(validRunId)) {
      try { rows.push(JSON.parse(readFileSync(join(runsRoot, id, 'run.json'), 'utf8')) as RunRecord); }
      catch { return; } // A broken history cannot prove consecutiveness.
    }
    const history = rows.filter(r => r.playbook === current.playbook && r.kind === current.kind && r.ended_at && ['ok', 'wrong'].includes(r.state))
      .sort((a, b) => a.ended_at!.localeCompare(b.ended_at!) || a.id.localeCompare(b.id));
    const index = history.findIndex(r => r.id === current.id);
    if (index < 0) return;
    const store = new CardStore(stateRoot);
    try {
      const prefix = `playbook-repair:${createHash('sha256').update(JSON.stringify([current.playbook, current.kind])).digest('hex')}:`;
      const open = store.listCards({ open: true }).find(c => c.goalId.startsWith(prefix));
      if (current.state === 'ok') {
        if (open) store.appendSection(open.id, { key: `incidents:playbook-pass:${current.id}`, owner: 'test-playbooks', content: `Later passing run: ${current.id} on ${current.kind}, commit ${current.commit || 'unknown'}.` });
        return;
      }
      if (index < 2) return;
      const first = history[index - 1]!;
      // A card may exist without its intake section if the process was interrupted.
      if (open && (open.goalId !== `${prefix}${first.id}` || open.sections.some(s => s.key === 'intake:wish:0'))) return;
      const good = history.slice(0, index - 1).reverse().find(r => r.state === 'ok' && r.playbook_hash === current.playbook_hash);
      if (!good || first.state !== 'wrong' || first.playbook_hash !== current.playbook_hash || !current.first_wrong || first.first_wrong?.step !== current.first_wrong.step) return;
      // The last good run must precede the consecutive wrong pair on this recipe revision.
      if (history.slice(history.indexOf(good) + 1, index - 1).some(r => r.playbook_hash !== current.playbook_hash)) return;
      const readEvents = (row: RunRecord): StepEvent[] => readFileSync(join(runsRoot, row.id, 'steps.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as StepEvent);
      let a: StepEvent[], b: StepEvent[];
      try { a = readEvents(first); b = readEvents(current); } catch { return; }
      const measured = (events: StepEvent[]) => events.length > 0 && events.every(e => e.state !== 'not-measured') && events.at(-1)?.state === 'wrong' && events.at(-1)?.step === current.first_wrong!.step;
      if (!measured(a) || !measured(b)) return;
      const ea = a.at(-1)!, eb = b.at(-1)!;
      const step = steps.find(s => s.id === current.first_wrong!.step);
      const value = (v: unknown) => v === undefined || v === null ? 'unknown / not looked at' : JSON.stringify(v);
      const title = `${current.kind} failure at ${current.first_wrong.step} (other systems: unknown)`;
      const text = `${title}\nRecipe: ${current.playbook}\nSystem: ${current.kind}; machine: ${current.machine}\nUser action: ${value(step)}\nStep: ${current.first_wrong.step}\nExpected: ${value(eb.expected)}\nObserved: ${value(ea.seen)}; ${value(eb.seen)}\nFailing runs: ${first.id}, ${current.id}\nPictures: ${value(ea.picture)} (${first.id}), ${value(eb.picture)} (${current.id})\nLast good commit: ${good.commit || 'unknown'}; first bad commit: unknown (between ${good.commit || 'unknown'} and ${first.commit || 'unknown'}; intervening builds not established).`;
      const card = open ?? store.createCard({ goalId: `${prefix}${first.id}`, title });
      store.appendSection(card.id, { key: 'intake:wish:0', owner: 'steward', content: JSON.stringify({ source: 'playbook', title, text }) });
    } finally { store.close(); }
  }, { breakDeadHolder: true });
}
