// CROWN-GOAL-APPLY — `autopilot goal set --seat <SEAT> "<goal>" --from <seat>`: set another seat's autopilot goal chip.
// The CLI posts ONE mail carrying the structured `goal` field; the receiving seat's TUI applies it to its autopilot state
// (the same store autopilot_set writes) — logged `autopilot goal-applied {source, msgId}` and one transcript line.
// OP / CLAUDE-OP may set any seat's goal; a space coordinator its own hands' (federation ladder); any seat with --crown-directive <id>.
import type { Command } from 'commander';
import { defaultMsgStorePath, openMsgStore } from '../msg/msg-store.js';
import { goalSetEnvelope, goalSetterVerdict, type GoalLadder } from '../session-autopilot/crown-goal-apply.js';

import { repairConductorGoal, repairConductorGoals, reviveConductorGoal } from './pr-land-conductor-map.js';
import { randomUUID } from 'node:crypto';

export interface AutopilotGoalCliDeps {
  revive?: (id: string, by: string, fix?: string) => void | Promise<void>;
  repair?: typeof repairConductorGoal;
  repairMany?: typeof repairConductorGoals;
  msgPath?: () => string;
  /** The seat running the CLI when --from is omitted (default ELANOUS_TRACK). */
  callerSeat?: () => string | null;
  out?: { log: (line: string) => void; error: (line: string) => void };
  /** The federation ladder (default: els journal ⊕ federation.yaml) — read only when the sender is not OP / CLAUDE-OP. */
  ladder?: () => GoalLadder | null;
  /** Override fleet conductor directory for goal hold management. */
  conductorDir?: () => string;
}

export function registerAutopilotGoalCommands(program: Command, deps: AutopilotGoalCliDeps = {}): void {
  const out = deps.out ?? { log: (line: string) => console.log(line), error: (line: string) => console.error(line) };
  const callerSeat = deps.callerSeat ?? (() => process.env.ELANOUS_TRACK?.trim() || null);
  const ladder = deps.ladder ?? (() => (require('../msg/hand-raise-ladder.js') as typeof import('../msg/hand-raise-ladder.js')).loadFederationLadder());
  const autopilot = program.commands.find((c) => c.name() === 'autopilot') ?? program.command('autopilot').description('Session autopilot (seat goal)');
  const host = autopilot.command('host').description('Control conductor placement on a host');
  const changeHost = (name: string, opts: { by?: string; until?: string; why?: string }, release: boolean) => {
    try {
      const by = opts.by?.trim() || callerSeat()?.trim() || '';
      if (!by) throw new Error('--by is required when ELANOUS_TRACK is unset');
      const { effectiveStateRoot } = require('../instance/resolve.js') as typeof import('../instance/resolve.js');
      const { assertMsgPostLedgerWriteAllowed } = require('../msg/ledger-write-hq-guard.js') as typeof import('../msg/ledger-write-hq-guard.js');
      const { liveDeps, changeOperatorHostHold } = require('../kit/fleet-conductor/graph-nodes.js') as typeof import('../kit/fleet-conductor/graph-nodes.js');
      const stateRoot = effectiveStateRoot();
      assertMsgPostLedgerWriteAllowed({ ledgerRoot: stateRoot });
      const d = liveDeps({ input: { vars: { stateRoot } } });
      changeOperatorHostHold({ ...d, runId: randomUUID() }, name, by, release ? undefined : { until: opts.until ?? '', why: opts.why ?? '' });
      out.log(release ? `${name}: released by ${by}` : `${name}: held until ${opts.until} by ${by}: ${opts.why}`);
    } catch (error) {
      out.error(`autopilot host: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 2;
    }
  };
  host.command('hold <host>').description('Hold new conductor placement until an expiry')
    .requiredOption('--until <time>', 'expiry as an ISO timestamp').requiredOption('--why <reason>', 'reason for the hold')
    .option('--by <operator>', 'operator setting the hold (default: ELANOUS_TRACK)')
    .action((name: string, opts: { by?: string; until?: string; why?: string }) => changeHost(name, opts, false));
  host.command('release <host>').description('Release an operator conductor placement hold')
    .option('--by <operator>', 'operator releasing the hold (default: ELANOUS_TRACK)')
    .action((name: string, opts: { by?: string }) => changeHost(name, opts, true));
  const goal = autopilot.command('goal').description('Seat autopilot goal');
  goal.command('set <goal>').description('Set a seat\'s autopilot goal chip (posts one structured goal mail; the seat\'s TUI applies it)')
    .requiredOption('--seat <seat>', 'seat whose goal is set (e.g. OP)')
    .option('--from <seat>', 'sending seat: OP / CLAUDE-OP, or a space coordinator for its own hands (default: ELANOUS_TRACK)')
    .option('--crown-directive <id>', 'crown directive ID this goal executes (lets any sender set it)')
    .option('--done <condition>', 'one line: when the goal is done')
    .option('--task', 'a TASK goal (concrete done-when: cell · PR · receipt) — the seat continues it on its own; without it the goal is standing (checked on the cadence only)')
    .option('--json')
    .action((text: string, opts: { seat: string; from?: string; crownDirective?: string; done?: string; task?: boolean; json?: boolean }) => {
      try {
        const from = opts.from ?? callerSeat() ?? '';
        if (!from.trim()) throw new Error('--from is required (OP / CLAUDE-OP or a space coordinator)');
        const envelope = { ...goalSetEnvelope({ from, seat: opts.seat, goal: text, ladder, ...(opts.crownDirective ? { crownDirective: opts.crownDirective } : {}) }),
          ...(opts.done?.trim() ? { doneWhen: opts.done.trim() } : {}), ...(opts.task ? { refs: ['goal:task'] } : {}) };
        const store = openMsgStore((deps.msgPath ?? defaultMsgStorePath)());
        let id: number;
        try { id = store.post(envelope, { dedupe: false }).id; } finally { store.close(); }
        if (opts.json) out.log(JSON.stringify({ ok: true, msgId: id, seat: envelope.to, from: envelope.from, goal: envelope.goal }));
        else out.log(`goal mail #${id} → ${envelope.to}: ${envelope.goal} (applied by the seat's TUI on arrival)`);
      } catch (error) {
        out.error(`autopilot goal set: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 2;
      }
    });
  goal.command('revive <id>').description('Reroute one carded fleet conductor goal for a fresh attempt')
    .option('--needs <commit>', 'the commit that holds the fix: the goal goes only to a server whose build has it (default: the build HQ installed last)')
    .action(async (id: string, opts: { needs?: string }) => {
      try {
        const by = callerSeat()?.trim().toUpperCase() ?? '';
        const verdict = goalSetterVerdict({ sender: by, ladder });
        if (!verdict.ok || verdict.by !== 'hq') throw new Error('HQ seat permission required');
        const waits = (deps.revive ?? reviveConductorGoal)(id, by, opts.needs);
        if (waits) await waits;
        out.log(`${id} → routed`);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        out.error(`autopilot goal revive: ${reason.replace(/\s+/g, ' ')}`);
        process.exitCode = 2;
      }
    });
  // REPAIR-MANY-ONE-TURN: a list of red PRs in one turn of the conductor ledger (one process, one wait) instead of one `repair` each.
  goal.command('repair-many').description('Start the repair goals of many red PRs in one turn of the conductor ledger (file lines: <pr> <full head> <why>; 0 = at least one started or in line, 2 = all refused)')
    .requiredOption('--file <path>', 'one PR per line: number, full 40-character head, why (tab separated)')
    .option('--by <seat>', 'who asks (default: ELANOUS_TRACK)')
    .action(async (opts: { file: string; by?: string }) => {
      try {
        const by = (opts.by ?? callerSeat() ?? '').trim().toUpperCase();
        if (!by) throw new Error('--by is required');
        const { readFileSync } = await import('node:fs');
        const asks: { pr: number; head: string; why: string; by: string }[] = [], bad: string[] = [];
        for (const line of readFileSync(opts.file, 'utf8').split('\n')) {
          if (!line.trim()) continue;
          const [pr = '', head = '', ...rest] = line.split('\t');
          if (!/^[1-9]\d*$/u.test(pr.trim()) || !/^[0-9a-f]{40}$/u.test(head.trim())) { bad.push(line.slice(0, 80)); continue; }
          asks.push({ pr: Number(pr.trim()), head: head.trim(), why: rest.join('\t').trim() || 'red check', by });
        }
        for (const b of bad) out.log(`refused: not «<pr> <full head> <why>»: ${b}`);
        const rs = await (deps.repairMany ?? repairConductorGoals)(asks);
        rs.forEach((r, i) => out.log(r.outcome === 'refused' || r.outcome === 'merged' ? `#${asks[i]!.pr} ${r.outcome}: ${r.why.replace(/\s+/g, ' ')}` : `#${asks[i]!.pr} ${r.goal} → ${r.outcome}: ${r.why}`));
        if (!rs.some(r => r.outcome !== 'refused')) process.exitCode = 2;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        out.error(`autopilot goal repair-many: ${reason.replace(/\s+/g, ' ')}`);
        process.exitCode = 2;
      }
    });
  goal.command('repair <pr>').description('Start the repair goal of a PR again for a head whose check is red (0 = started, 3 = a goal is already in line, 2 = refused)')
    .requiredOption('--head <sha>', 'the full red head; a PR that moved on is refused')
    .requiredOption('--why <text>', 'the refusal, used when no receipt here names what fails')
    .option('--by <seat>', 'who asks (default: ELANOUS_TRACK)')
    .action(async (pr: string, opts: { head: string; why: string; by?: string }) => {
      try {
        if (!/^[1-9]\d*$/u.test(pr) || !/^[0-9a-f]{40}$/u.test(opts.head)) throw new Error('a PR number and a full 40-character head are required');
        const by = (opts.by ?? callerSeat() ?? '').trim().toUpperCase();
        if (!by) throw new Error('--by is required');
        const r = await (deps.repair ?? repairConductorGoal)({ pr: Number(pr), head: opts.head, why: opts.why, by });
        if (r.outcome === 'refused') throw new Error(r.why);
        if (r.outcome === 'merged') { out.log(`already-merged: ${r.why}`); return; }
        out.log(`${r.goal} → ${r.outcome}: ${r.why}`);
        if (r.outcome === 'in-line') process.exitCode = 3; // not done: whoever asks looks again when that goal has ended
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        out.error(`autopilot goal repair: ${reason.replace(/\s+/g, ' ')}`);
        process.exitCode = 2;
      }
    });
  goal.command('release-hold <id>').description('Remove an explicit fleet conductor goal hold by id')
    .action((id: string) => {
      try {
        const { effectiveStateRoot } = require('../instance/resolve.js') as typeof import('../instance/resolve.js');
        const { liveDeps, removeGoalHold } = require('../kit/fleet-conductor/graph-nodes.js') as typeof import('../kit/fleet-conductor/graph-nodes.js');
        const dir = deps.conductorDir ? deps.conductorDir() : liveDeps({ input: { vars: { stateRoot: effectiveStateRoot() } } }).dir;
        if (!removeGoalHold({ dir }, id)) throw new Error(`goal hold not found: ${id}`);
        out.log(`${id} → released`);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        out.error(`autopilot goal release-hold: ${reason.replace(/\s+/g, ' ')}`);
        process.exitCode = 2;
      }
    });
}
