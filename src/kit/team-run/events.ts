// kit/team-run/events — what a member of a team did, as one `organ-event@1` line. The only place that turns it into a line, for the
// six ways of working together (src/kit/union-spec) and for the Elans of an organ (src/kit/elan-organ) alike.
//
// The lines go into the store the Elan stage reads (src/work-canvas/organ-event-store.ts). A `work_together` run has its own organ
// there, `team-run-<id of the saved run>`. Nothing lists these runs yet: `store.list()` leaves them out unless they are asked for.
import { hostname } from 'node:os';
import { isAbsolute, relative } from 'node:path';
import { redactSecretText } from '../../debug/secret-redaction.js';
import { teamRunPolicy } from './policy.js';
import { stopSentence, type TeamStop } from './run.js';
import { TEAM_RUN_PREFIX } from './view.js';

export { TEAM_RUN_PREFIX };
export const teamRunOrgan = (run: string): string => `${TEAM_RUN_PREFIX}${run}`;

/** The chat itself on the stage: it gave out the work, and what is sent back goes back through it. */
export const LEAD = 'lead';

interface Who { readonly member: string; readonly node: string }
export type TeamFact =
  | { readonly kind: 'formed'; readonly title: string; readonly goal: string }
  | { readonly kind: 'joined'; readonly member: string; readonly name: string; /** A person can enter it. */ readonly terminal?: true }
  | Who & { readonly kind: 'assigned'; readonly name: string }
  | Who & { readonly kind: 'waiting'; readonly why?: string }
  | Who & { readonly kind: 'started'; readonly say?: string }
  | Who & { readonly kind: 'words'; readonly text: string }
  | Who & { readonly kind: 'ended'; readonly how: 'done' | 'failed' | 'died' | 'stopped'; readonly text?: string; readonly why?: string }
  /** It asks the person in its own terminal, and is answered only there: no question of the chat and no decision card. Nobody can say how it
   *  stands = `unknown`. */
  | Who & { readonly kind: 'asks'; readonly text: string }
  | Who & { readonly kind: 'unknown'; readonly why: string }
  | { readonly kind: 'handed-over'; readonly from: string; readonly to: string; readonly text: string }
  | { readonly kind: 'sent-back'; readonly from: string; readonly to: string; readonly check: string }
  | { readonly kind: 'question' | 'answer'; readonly from: string; readonly to: string; readonly text: string }
  | { readonly kind: 'result'; readonly answered: number; readonly asked: number }
  | { readonly kind: 'stopped'; readonly stop: Pick<TeamStop, 'ended' | 'left' | 'kept'> }
  /** The service ended in the middle; what was known before and is still so was said in the lines before this one. */
  | { readonly kind: 'cut-off' }
  | { readonly kind: 'over'; readonly how: 'done' | 'failed' | 'cancelled'; readonly text: string };

export interface TeamLine { readonly type: string; readonly say?: string; readonly [field: string]: unknown }

/** Pure: one fact → its lines. `more` = fields only the caller knows (an organ's department, slot, brain). */
export function teamLines(fact: TeamFact, more: Readonly<Record<string, unknown>> = {}): TeamLine[] {
  const line = (type: string, fields: Record<string, unknown>, say?: string): TeamLine => ({ type, ...(say ? { say } : {}), ...fields, ...more });
  const of = (who: Who): { node: string; elan: string } => ({ node: who.node, elan: who.member });
  switch (fact.kind) {
    case 'formed': return [
      line('goal.received', { goal: fact.goal }),
      line('organ.formed', { title: fact.title, depts: {}, nodes: [] }, 'The team is formed.'),
      line('member.joined', { member: { id: LEAD, name: 'Elanous', role: 'captain' } }),
      line('captain.elected', { member: LEAD, why: 'The chat leads its team.' }),
    ];
    case 'joined': return [line('member.joined', { member: { id: fact.member, name: fact.name, role: 'member', body: fact.terminal ? 'terminal' : 'subagent' } })];
    case 'assigned': return [line('assign', { from: LEAD, to: fact.member, tasks: [fact.node], text: fact.node }, `${fact.name} takes ${fact.node}.`)];
    case 'waiting': return [line('member.waiting', { member: fact.member, node: fact.node, ...(fact.why ? { why: fact.why } : {}) }, 'Waits for a free place.')];
    case 'asks': return [line('member.asks', { member: fact.member, node: fact.node, ask: fact.text })];
    case 'unknown': return [line('member.unknown', { member: fact.member, node: fact.node, why: fact.why })];
    case 'started': return [line('node.started', of(fact), fact.say)];
    case 'words': return [line('node.progress', { ...of(fact), text: fact.text })];
    case 'ended': return [line(fact.how === 'done' ? 'node.done' : 'node.failed', { ...of(fact), ...(fact.how === 'stopped' ? { stopped: true } : {}), ...(fact.text === undefined ? {} : { note: fact.text }), ...(fact.why ? { why: fact.why } : {}) })];
    case 'handed-over': return [line('handoff', { from: fact.from, to: fact.to, text: fact.text })];
    // The stage draws a return from a failed check of the lead; `by` keeps who looked.
    case 'sent-back': return [
      line('consistency-check', { by: fact.from, maker: fact.to, checks: [{ id: fact.check, label: fact.check, ok: false }] }),
      line('handoff', { from: LEAD, to: fact.to, by: fact.from, text: fact.check, sentBack: true }),
    ];
    case 'question': case 'answer': return [line('signal.sent', { from: fact.from, to: fact.to, kind: fact.kind, text: fact.text })];
    case 'result': return [line('aggregate', { into: { title: 'result' }, answered: fact.answered, asked: fact.asked }, `${fact.answered} of ${fact.asked} answered.`)];
    case 'stopped': return [line('team.stopped', { ended: [...fact.stop.ended], left: [...fact.stop.left], ...(fact.stop.kept?.length ? { kept: [...fact.stop.kept] } : {}) }, stopSentence(fact.stop))];
    case 'cut-off': return [line('team.cut-off', {}, 'Elanous was started again while this team worked.')];
    case 'over': return [line('organ.dissolved', { outcome: fact.how, reason: fact.text })];
  }
}

/** Text for a line: no secret, no path outside the project, no name of a machine, one line, cut. */
export function lineText(text: string, most: number, project?: string): string {
  const inside = (path: string): string => {
    const own = project ? relative(project, path) : '..';
    return own && !own.startsWith('..') && !isAbsolute(own) ? own : '(a file elsewhere)';
  };
  let clean = redactSecretText(text)
    .replace(/file:\/\/\S+/giu, '(a file elsewhere)')
    .replace(/(?<![\w:/.])\/(?:[^\s/'"`,;:)\]]+\/)+[^\s'"`,;:)\]]*/gu, inside)
    .replace(/(?<!\w)(?:~\/|[A-Za-z]:\\|\\\\)[^\s'"`,;)\]]*/gu, '(a file elsewhere)')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/gu, '(a computer)')
    .replace(/\b[\w-]+(?:\.[\w-]+)*\.(?:ts\.net|local|internal)\b/giu, '(a computer)');
  const machine = hostname(), short = machine.split('.')[0]!;
  for (const name of [machine, short]) if (name.length > 2) clean = clean.replace(new RegExp(`(?<![\\w-])${name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?![\\w-])`, 'giu'), '(a computer)');
  const letters = [...clean.replace(/\s+/gu, ' ').trim()];
  return letters.length > most ? `${letters.slice(0, most - 1).join('')}…` : letters.join('');
}

export interface TeamMemberLines {
  waiting(): void;
  started(): void;
  /** Exactly the words the chat's own list shows. */
  words(text: string): void;
  ended(how: 'done' | 'failed' | 'stopped'): void;
}

/** Writes one run of the six ways. `append` puts lines into the store; what it does wrong never changes the run. */
export function teamRunLines(input: { readonly append: (lines: readonly TeamLine[]) => void; readonly project?: string }) {
  const { textMax, nameMax } = teamRunPolicy().lines;
  const text = (value: string): string => lineText(value, textMax, input.project);
  const write = (fact: TeamFact): void => { try { input.append(teamLines(fact)); } catch { /* the observer cannot change the run */ } };
  const tiles: { id: string; name: string; busy: boolean }[] = [];
  let parts = 0, answered = 0;
  const nodes = new Set<string>();
  const nameOf = (name: string): string => lineText(name, nameMax, input.project) || 'member';
  const join = (name: string): (typeof tiles)[number] => {
    const tile = { id: `member-${tiles.length + 1}`, name, busy: false };
    tiles.push(tile);
    write({ kind: 'joined', member: tile.id, name });
    return tile;
  };
  /** The newest place of a name: the engines speak of members by name. */
  const newest = (name: string): (typeof tiles)[number] | undefined => tiles.filter((tile) => tile.name === nameOf(name)).at(-1);
  return {
    formed(title: string, goal: string): void { write({ kind: 'formed', title: text(title), goal: text(goal) }); },
    /** A member takes a part. One that finished its last part keeps its place on the stage. */
    member(memberName: string, about: string): TeamMemberLines {
      const name = nameOf(memberName);
      const mine = tiles.find((one) => one.name === name && !one.busy) ?? join(name);
      mine.busy = true;
      parts += 1;
      // The part in words; the same words again get a number, so that each part keeps its own line.
      const part = text(about) || name;
      let node = part;
      for (let again = 2; nodes.has(node); again += 1) node = `${part} (${again})`;
      nodes.add(node);
      const who = { member: mine.id, node };
      let started = false, ended = false, last = '';
      write({ kind: 'assigned', ...who, name });
      const start = (): void => { if (!started) { started = true; write({ kind: 'started', ...who }); } };
      return {
        waiting() { if (!started && !ended) write({ kind: 'waiting', ...who }); },
        started() { if (!ended) start(); },
        words(value) { const said = text(value); if (ended || !said || said === last) return; last = said; start(); write({ kind: 'words', ...who, text: said }); },
        ended(how) { if (ended) return; ended = true; mine.busy = false; if (how === 'done') answered += 1; write({ kind: 'ended', ...who, how }); },
      };
    },
    /** What the engine passed from one member to another. The next one may not have begun yet. */
    passed(kind: 'handed-over' | 'sent-back' | 'question' | 'answer', from: string, to: string, what: string): void {
      // A check that was measured, not judged by a member, comes back from the chat itself.
      const a = newest(from)?.id ?? (kind === 'sent-back' ? LEAD : undefined);
      if (!a) return;
      const b = (newest(to) ?? join(nameOf(to))).id;
      write(kind === 'sent-back' ? { kind, from: a, to: b, check: text(what) } : { kind, from: a, to: b, text: text(what) });
    },
    stopped(stop: Pick<TeamStop, 'ended' | 'left' | 'kept'>): void { write({ kind: 'stopped', stop }); },
    over(how: 'done' | 'failed' | 'cancelled', why: string): void {
      if (how === 'done') write({ kind: 'result', answered, asked: parts });
      write({ kind: 'over', how, text: text(why) });
    },
  };
}
export type TeamRunLines = ReturnType<typeof teamRunLines>;
