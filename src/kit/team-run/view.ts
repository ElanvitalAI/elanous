// kit/team-run/view — what the one line of the chat says about a team, read from its `organ-event@1` lines. No imports: the page reads
// this file too. The same lines draw the stage (src/work-canvas/elan-stage.ts); here only who works, waits, asks or has ended is counted.
/** A run of the six ways keeps its lines as this organ; an organ of Elans keeps them under its own run. */
export const TEAM_RUN_PREFIX = 'team-run-';

export type SeenState = 'asks' | 'unknown' | 'failed' | 'stopped' | 'waits' | 'working' | 'idle' | 'done';
export interface TeamMemberView {
  readonly id: string;
  readonly name: string;
  /** The part it took last. */
  readonly does: string;
  readonly state: SeenState;
  /** Its question to the person, or the first words of its answer. */
  readonly words?: string;
  /** What it waits for, or how it ended, in plain words. */
  readonly why?: string;
  /** It works in a terminal that the person can enter. */
  readonly terminal?: true;
}
export interface TeamView {
  /** When the first member began. Null = nobody has. */
  readonly startedAt: string | null;
  readonly lastAt: string;
  readonly members: readonly TeamMemberView[];
  /** The run is over. Members that still work then are the ones that did not end. */
  readonly end: 'finished' | 'stopped' | null;
  /** Stopped, but these terminals were left alone because the person has them in hand. */
  readonly kept?: readonly string[];
  /** Elanous ended in the middle; the person has not put it away yet. */
  readonly cutOff?: true;
}
/** Why a member could not work when its program cannot sign in. The line shows it on a row of its own: only the person can help. */
export const CANNOT_SIGN_IN = 'it cannot sign in';
type Line = Readonly<Record<string, unknown>>;

/** A sentence without spaces, marks and capitals: «Stop it!» = «stopit». */
export const bareSentence = (sentence: string): string => sentence.toLowerCase().replace(/[\s.,!?~…]+/gu, '');

const word = (value: unknown): string | undefined => typeof value === 'string' && value ? value : undefined;

export function teamView(all: readonly Line[]): TeamView | null {
  const newest = Math.max(1, ...all.map((line) => Number(line.gen) || 1));
  const lines = all.filter((line) => (Number(line.gen) || 1) === newest);
  if (!lines.length) return null;
  const members = new Map<string, { name: string; parts: Map<string, { state: SeenState; words?: string; why?: string }>; asks?: string; terminal?: true }>();
  let lead: string | undefined, startedAt: string | null = null, end: TeamView['end'] = null, stopped = false, cutOff = false, kept: string[] = [];
  const add = (id: string, name?: string) => {
    let one = members.get(id);
    if (!one) members.set(id, one = { name: name ?? id, parts: new Map() });
    else if (name) one.name = name;
    return one;
  };
  for (const line of lines) {
    const who = word(line.elan) ?? word(line.member), node = word(line.node) ?? '';
    const part = (state: SeenState, words?: string): void => {
      if (!who) return;
      const one = add(who), { parts } = one, had = parts.get(node);
      if (one.terminal) parts.clear(); // a terminal does one thing at a time
      parts.delete(node); // the part it touched last stands last
      const why = word(line.why), said = words ?? (had?.state === 'asks' ? undefined : had?.words); // a question that was answered is over
      parts.set(node, { state, ...(said ? { words: said } : {}), ...(why ? { why } : {}) });
    };
    switch (line.type) {
      case 'member.joined': {
        const joined = line.member as { id?: unknown; name?: unknown; role?: unknown; body?: unknown } | string | undefined;
        const id = word(typeof joined === 'object' ? joined.id : joined);
        if (!id) break;
        if (typeof joined === 'object' && joined.role === 'captain') lead ??= id;
        const one = add(id, typeof joined === 'object' ? word(joined.name) : undefined);
        if (typeof joined === 'object' && joined.body === 'terminal') one.terminal = true;
        break;
      }
      case 'captain.elected': lead = word(line.member) ?? lead; break;
      case 'member.waiting': part('waits'); break;
      case 'node.started': startedAt ??= String(line.at); part('working'); break;
      case 'node.progress': part('working', word(line.text)); break;
      case 'node.done': part('done'); break;
      case 'node.failed': part(line.stopped === true ? 'stopped' : 'failed'); break;
      case 'human.needed': { const id = who ?? lead; if (id) add(id).asks = word(line.ask) ?? word(line.text) ?? word(line.say) ?? ''; break; }
      case 'human.replied': for (const one of members.values()) delete one.asks; break;
      case 'member.asks': part('asks', word(line.ask)); break;
      case 'member.unknown': part('unknown'); break;
      case 'team.stopped': stopped = true; if (Array.isArray(line.kept)) kept = line.kept.filter((name): name is string => typeof name === 'string'); break;
      case 'team.cut-off': cutOff = true; break;
      case 'organ.dissolved': end = stopped || line.outcome === 'cancelled' ? 'stopped' : 'finished'; break;
    }
  }
  const seen: TeamMemberView[] = [];
  for (const [id, one] of members) {
    // The one who leads is the chat itself; it is a row only while it asks.
    if (id === lead && one.asks === undefined) continue;
    const parts = [...one.parts].reverse(); // the newest first
    const now = parts.find(([, part]) => part.state === 'working') ?? parts.find(([, part]) => part.state === 'waits') ?? parts[0], why = now?.[1].why;
    const asks = one.asks !== undefined && !end, words = asks ? one.asks : now?.[1].words;
    seen.push({ id, name: one.name, does: now?.[0] ?? '', state: asks ? 'asks' : now?.[1].state ?? 'idle', ...(words ? { words } : {}), ...(why && !asks ? { why } : {}), ...(one.terminal ? { terminal: true } : {}) });
  }
  return { startedAt, lastAt: String(lines.at(-1)!.at), members: seen, end, ...(kept.length ? { kept } : {}), ...(cutOff && !end ? { cutOff: true } : {}) };
}

/** Whether the line is there at all, and what it has to say besides its counts. */
export function lineNow(view: TeamView | null, open: boolean, now: number, line: { readonly showAfterMs: number; readonly quietAfterMs: number }): 'none' | 'working' | 'quiet' | 'cut' | 'finished' | 'stopped' {
  if (view?.cutOff) return 'cut';
  if (!view?.startedAt) return 'none';
  const began = Date.parse(view.startedAt), last = Date.parse(view.lastAt), over = view.end !== null || !open;
  if ((over ? last : now) - began < line.showAfterMs && !view.members.some((one) => one.state === 'asks')) return 'none';
  if (view.end) return view.end;
  if (!open) return 'cut';
  // A terminal is looked at all the time: silence there is work, and «not known» has its own word.
  if (view.members.some((one) => one.terminal)) return 'working';
  return now - last >= line.quietAfterMs ? 'quiet' : 'working';
}

/** What the one button of the line does: end the team with its answer · end the answer that is still written · put the line away. The run
 *  itself decides, never its members: between two steps all of them can be finished while the next one is about to begin. What was cut off
 *  works no more, though it stands open until it is put away. */
export type TeamButton = 'stop' | 'stop-answer' | 'away';
export const teamButton = (view: Pick<TeamView, 'end' | 'cutOff'>, open: boolean, writing: boolean): TeamButton =>
  view.cutOff ? 'away' : open && view.end === null ? 'stop' : writing ? 'stop-answer' : 'away';
