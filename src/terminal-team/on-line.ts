// TERMINAL-TEAM — a team of terminals on the one line of the chat. Each member's state goes into the same record as every other team
// (src/kit/team-run/events.ts), and the team stands in the same list of runs, so «Show» and «Stop» work for it without a way of its own.
import { debug } from '../debug/log.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { workCanvasRuntime } from '../work-canvas/index.js';
import { teamLines, teamRunOrgan, lineText, type TeamFact, type TeamLine } from '../kit/team-run/events.js';
import { teamRunPolicy } from '../kit/team-run/policy.js';
import { openTeamRun, stopSentence, type TeamRun } from '../kit/team-run/run.js';
import type { Helper } from './helper.js';
import type { Member } from './member.js';
import { personHolds } from './person-holds.js';
import type { Team } from './team.js';

export type Append = (organ: string, lines: readonly TeamLine[], chat: string) => void;
/** The member's name is its name on the stage too: unique in a team, and the same after a restart. */
export const memberId = (name: string): string => `member-${name}`;

/** The store of this service; what it does wrong never changes the team. */
export const intoStore: Append = (organ, lines, chat) => {
  try { workCanvasRuntime(effectiveInstanceRoot()).store.append(organ, lines, { root: null, project: null, chat }); }
  catch (error) { debug.log('terminal.team', 'line-not-kept', { organ, reason: String(error) }, { level: 'warn' }); }
};

export class TeamOnLine {
  readonly run: TeamRun;
  private readonly told = new Map<string, string>();
  /** Set when a stop is over: who still runs then. Everybody else has stopped, also when its own loop has not looked yet. */
  private left: readonly string[] | null = null;

  constructor(private readonly team: Team, private readonly chat: string, close: (terminalIds: readonly string[]) => Promise<unknown>, private readonly append: Append = intoStore, private readonly project?: string) {
    this.run = openTeamRun({ id: team.id, chat, organ: teamRunOrgan(team.id) });
    this.write({ kind: 'formed', title: team.plan.way, goal: this.text(team.plan.purpose) });
    for (const one of team.helpers) {
      this.write({ kind: 'joined', member: memberId(one.plan.name), name: one.plan.name });
      this.run.add({ id: `${team.id}/${one.plan.name}`, name: one.plan.name, running: () => one.running, stop: () => one.stop() });
    }
    for (const one of team.members) {
      this.write({ kind: 'joined', member: memberId(one.plan.name), name: one.plan.name, terminal: true });
      this.run.add({ id: `${team.id}/${one.plan.name}`, name: one.plan.name,
        running: () => one.opened?.tile.isAlive ?? one.opening,
        // A terminal that is just opening is waited for: it ends with the others and never stays behind.
        // The person's hand comes first: a terminal the person has in hand is theirs to end.
        stop: async () => { await one.settled(); if (!one.opened) return; if (await personHolds(one)) return 'kept'; await close([one.opened.terminalId]); } });
    }
    // First the mark in the family, so that nothing new starts; then the run asks each member to end.
    this.run.signal.addEventListener('abort', () => {
      team.stop();
      void this.run.stop('').then((stop) => { this.left = stop.left; this.look(); this.write({ kind: 'stopped', stop }); this.write({ kind: 'over', how: 'cancelled', text: stopSentence(stop) }); });
    }, { once: true });
  }

  private text(value: string): string { return lineText(value, teamRunPolicy().lines.textMax, this.project); }
  private write(fact: TeamFact): void { this.append(teamRunOrgan(this.team.id), teamLines(fact), this.chat); }

  /** Writes what has changed since the last look. */
  look(): void { for (const one of [...this.team.members, ...this.team.helpers]) this.member(one); }

  private member(one: Member | Helper): void {
    const { name } = one.plan, over = this.left !== null && !this.left.includes(name) && ['working', 'waits', 'asks', 'unknown'].includes(one.state);
    const state = over ? 'stopped' : one.state, now = `${state} ${over ? '' : one.why}`;
    if (this.told.get(name) === now || (state === 'idle' && !this.told.has(name))) return;
    if (!this.told.has(name)) this.write({ kind: 'assigned', ...this.who(one), name });
    this.told.set(name, now);
    const who = this.who(one), why = one.why && !over ? { why: this.text(one.why) } : {};
    if (state === 'asks') this.write({ kind: 'asks', ...who, text: this.text(one.why) });
    else if (state === 'working') this.write({ kind: 'started', ...who });
    else if (state === 'waits') this.write({ kind: 'waiting', ...who, ...why });
    else if (state === 'unknown') this.write({ kind: 'unknown', ...who, why: this.text(one.why) });
    else if (state !== 'idle') this.write({ kind: 'ended', ...who, how: state, ...why });
  }
  private who(one: Member | Helper): { member: string; node: string } { return { member: memberId(one.plan.name), node: this.text(one.plan.does) }; }

  /** The team has ended by itself. A stop writes its own end. */
  over(ok: boolean): void {
    if (this.run.signal.aborted) return;
    this.look();
    this.write({ kind: 'over', how: ok ? 'done' : 'failed', text: ok ? 'The team has finished.' : 'The team ended without a result.' });
    this.run.end();
  }
}
