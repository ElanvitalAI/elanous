// kit/team-run/run — the members one chat started, and the one place that ends them.
//
// S: a chat starts a team in two ways: `work_together` (members in this process) and `convene_organ` (an organ's Elans).
// C: a stop reached the first kind and nobody looked whether the members had ended; it did not reach the second kind at all.
// Q: how does a stop end the whole team, and only it, and say the truth about whoever did not end?
// A: each run writes down its own members here. A stop asks each of them to end, reads the same list again until nobody is left or
//    the wait is over, and names whoever is still there. Nothing is ever looked up by a process name.
//
// A further kind of member (a program in a terminal) joins with `run.add({ id, name, running, stop })`; the stop then covers it too.
import { debug } from '../../debug/log.js';
import { teamRunPolicy } from './policy.js';

export interface TeamMember {
  readonly id: string;
  /** What the person calls it. */
  readonly name: string;
  /** Asked anew each time; never a remembered answer. */
  running(): boolean;
  /** Asks this one member to end. It may be asked once only. Answers «kept» when it was left alone because the person uses it. */
  stop(why: string): unknown;
}
export interface TeamStop {
  readonly run: string;
  /** Members that ran when the stop came and have ended. */
  readonly ended: readonly string[];
  /** Members that still run although they were asked to end. */
  readonly left: readonly string[];
  /** Members that were left alone on purpose: the person has their terminal in hand, and only the person ends them. */
  readonly kept?: readonly string[];
}
export interface TeamRun {
  readonly id: string;
  /** The chat that started it. Null = no chat; then only its own caller can stop it. */
  readonly chat: string | null;
  /** Where its lines are kept (an organ of the store). */
  readonly organ: string | null;
  /** Fires when the run is stopped: whatever starts members must start no more. */
  readonly signal: AbortSignal;
  add(member: TeamMember): void;
  /** One stop for one run: a second call hears the first one's answer, and a run that has ended is not stopped at all. */
  stop(why: string): Promise<TeamStop>;
  /** The run has ended by itself, or its stop is over. */
  end(): void;
}

const open = new Map<string, TeamRun>();

export function openTeamRun(input: { readonly id: string; readonly chat?: string | null; readonly organ?: string }, wait: { readonly waitMs: number; readonly lookEveryMs: number } = teamRunPolicy().stop): TeamRun {
  if (open.has(input.id)) throw new Error(`team run ${input.id} is open already`);
  const members: TeamMember[] = [], asked = new Set<TeamMember>(), refused = new Set<TeamMember>(), kept = new Set<TeamMember>();
  const controller = new AbortController();
  let why = '', stopping: Promise<TeamStop> | undefined, over = false;
  const runs = (member: TeamMember): boolean => {
    // Whoever cannot tell is not called ended.
    try { return member.running(); } catch { return true; }
  };
  const ask = (member: TeamMember): void => {
    if (asked.has(member) || !runs(member)) return;
    asked.add(member);
    try { void Promise.resolve(member.stop(why)).then((said) => { if (said === 'kept') kept.add(member); }).catch(() => { refused.add(member); }); } catch { refused.add(member); }
  };
  const end = (): void => { over = true; if (open.get(input.id) === run) open.delete(input.id); };
  const run: TeamRun = {
    id: input.id, chat: input.chat ?? null, organ: input.organ ?? null, signal: controller.signal,
    add(member) { members.push(member); if (stopping) ask(member); },
    stop(reason) {
      if (stopping) return stopping;
      if (over) return Promise.resolve({ run: input.id, ended: [], left: [] });
      why = reason;
      let answer!: (stop: TeamStop) => void;
      stopping = new Promise((resolve) => { answer = resolve; });
      controller.abort(new Error(reason));
      for (const member of members) ask(member);
      void (async () => {
        const until = Date.now() + wait.waitMs;
        const left = (): TeamMember[] => [...asked].filter((one) => !kept.has(one) && runs(one));
        while (left().length && Date.now() < until) await new Promise<void>((resolve) => { setTimeout(resolve, wait.lookEveryMs); }); // wait-reason: the members were asked to end; the list is read again until none is left or the wait is over
        const still = new Set(left());
        const stop = { run: input.id, ended: [...asked].filter((one) => !still.has(one) && !kept.has(one)).map((one) => one.name), left: [...still].map((one) => one.name),
          ...(kept.size ? { kept: [...kept].map((one) => one.name) } : {}) };
        debug.log('team-run', 'stopped', { run: input.id, reason, ended: stop.ended.length, left: stop.left.length, refused: refused.size }, still.size ? { level: 'warn' } : undefined);
        end();
        answer(stop);
      })();
      return stopping;
    },
    end,
  };
  open.set(input.id, run);
  return run;
}

/** The runs this chat started that have not ended. */
export const teamRunsOf = (chat: string): TeamRun[] => [...open.values()].filter((run) => run.chat === chat);

/** The run whose lines are kept there, while it is open. */
export const teamRunAt = (organ: string): TeamRun | undefined => [...open.values()].find((run) => run.organ === organ);

/** The stop button, Esc or a typed «stop» of one chat. The run of another chat is never touched. */
export const stopTeamsOf = (chat: string, why: string): Promise<TeamStop[]> => Promise.all(teamRunsOf(chat).map((run) => run.stop(why)));

/** One plain sentence about a stop, for the lines of a run and for the model that answers the person. */
export function stopSentence(stop: Pick<TeamStop, 'ended' | 'left' | 'kept'>): string {
  const ended = `Stopped: ${stop.ended.length} ended`;
  const kept = stop.kept?.length ? ` Left alone because the person uses the terminal: ${stop.kept.join(', ')}.` : '';
  return (stop.left.length ? `${ended}, ${stop.left.length} still running: ${stop.left.join(', ')}.` : kept ? `${ended}.` : `${ended}, none left.`) + kept;
}
