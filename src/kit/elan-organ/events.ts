// kit/elan-organ/events — every organ step as one `elanous/organ-event@1` line (ELAN-ORGAN-LIVE-STARTELAN · the swarm visual
// contract, plan «elan-swarm-visual» §2: { v:1, seq, at, organ, gen, type, say? } ⊕ per-type fields).
//
// S: the organ engine writes moves on its channel (channel-g<n>.jsonl), and the channel is removed at dissolution.
// C: the swarm view, the desktop «Working now» card and a recording need a stable line per step (formed · joined · assign · node ·
//    artifact · dissolved · memory) that outlives the organ — the demo built that mapping by hand in its own script.
// Q: one pure mapping from the engine's moves (⊕ the live driver's Elan starts and ends) to organ-event@1 lines?
// A: `organEvents(moves, ctx)` (pure) and `elanEvents(...)` for the driver's Elan facts; the store appends them to
//    `<stateRoot>/elan/organs/<id>/events-g<n>.jsonl` (kept after dissolution — it IS the recording). `say` is a rule sentence built
//    from event values only (numbers never come from a model).
//
// 세 얼굴: 관측 = events-g<n>.jsonl (seq monotonic per generation) / 판단 근거 = the moves themselves / 수복과 인계 = a move kind with
//          no visual type is a `signal.sent` line with its kind (never dropped).
import type { OrganMemoryNote, OrganMove } from './tick.js';
import type { CaptainPlacement } from './live.js';
import type { OrganSpec } from './spec.js';
import { teamLines, type TeamFact } from '../team-run/events.js';

/** Why an organ ends when the chat that started it was stopped. */
export const STOPPED_BY_CHAT = 'the chat was stopped';

export const ORGAN_EVENT_API = 'elanous/organ-event@1';
export interface OrganEventLine { readonly v: 1; readonly seq: number; readonly at: string; readonly organ: string; readonly gen: number; readonly type: string; readonly say?: string; readonly [k: string]: unknown }

/** A single source of narration, including events produced directly by the live driver. */
export function organEventSay(line: OrganEventLine): OrganEventLine {
  const text = (value: unknown): string => typeof value === 'string' ? value : '';
  const subject = text(line.node) || text(line.slot) || text(line.member) || text(line.organ);
  const detail = text(line.reason) || text(line.note) || text(line.why) || text(line.text);
  const fallback = `${line.type.replace(/[._-]+/g, ' ')} — ${subject}${detail ? `: ${detail}` : ''}.`;
  const say = (text(line.say).trim() || fallback).replace(/\s+/gu, ' ').trim();
  return { ...line, say };
}

/** A raised decision carries the ledger keys the board must submit and the labels it must display. */
export interface RaisedOrganDecision {
  readonly id: string;
  readonly options: readonly { readonly key: string; readonly label: string }[];
  readonly default?: string;
}

export interface OrganEventContext {
  readonly spec: OrganSpec;
  readonly gen: number;
  readonly at: string;
  /** seq of the last line already written in this generation (0 = none). */
  readonly seq0: number;
  /** slot → its task member role (department lane). */
  readonly slotRole: (slot: string) => string | null;
  /** slot → the Elan instance on it (null = not started yet). */
  readonly slotElan?: (slot: string) => string | null;
  /** The units the organ formed on (id → role · goal) — organ.formed nodes. */
  readonly units?: ReadonlyArray<{ readonly id: string; readonly role?: string; readonly goal?: string; readonly title?: string }>;
}

const elanName = (role: string): string => `${role.charAt(0).toUpperCase()}${role.slice(1)} Elan`;

/** Pure: the department table of organ.formed (every task member · label = its `label:` or role · color when declared). */
export function organDepts(spec: OrganSpec): Record<string, { label: string; color?: string; template?: string }> {
  return Object.fromEntries(spec.members.filter(m => m.kind === 'task').map(m => [m.role, { label: m.label ?? m.role, ...(m.color ? { color: m.color } : {}), ...(m.template ? { template: m.template } : {}) }]));
}

/** Pure: engine moves → organ-event@1 lines (seq continues from ctx.seq0). */
export function organEvents(moves: readonly OrganMove[], ctx: OrganEventContext): OrganEventLine[] {
  const out: OrganEventLine[] = [];
  const push = (type: string, fields: Record<string, unknown>, say?: string): void => {
    out.push(organEventSay({ v: 1, seq: ctx.seq0 + out.length + 1, at: ctx.at, organ: ctx.spec.id, gen: ctx.gen, type, ...(say ? { say } : {}), ...fields }));
  };
  const elanOf = (slot: string | undefined): string => (slot ? ctx.slotElan?.(slot) ?? slot : 'organ');
  for (const m of moves) {
    switch (m.kind) {
      case 'convene':
        push('goal.received', { goal: ctx.spec.goal, project: ctx.spec.id, by: m.by, files: [] }, `${(m.units ?? []).length} work unit(s) arrived — the organ convenes.`);
        break;
      case 'open-channel':
        push('organ.formed', { title: ctx.spec.title, depts: organDepts(ctx.spec),
          nodes: (ctx.units ?? []).map(u => ({ id: u.id, label: u.title ?? u.goal ?? u.id, dept: u.role ?? null, deps: [] })) }, `The organ is formed (${(ctx.units ?? []).length} units).`);
        break;
      case 'elect':
        push('member.joined', { member: { id: m.by, name: 'Captain Elan', role: 'captain' } });
        push('captain.elected', { member: m.by, why: m.why });
        break;
      case 'split': case 'resplit': {
        const role = m.slot ? ctx.slotRole(m.slot) : null;
        const elan = elanOf(m.slot);
        push('member.joined', { member: { id: elan, name: elanName(role ?? 'task'), role: 'dept', dept: role }, slot: m.slot });
        push('assign', { from: m.by, to: elan, tasks: [...(m.units ?? [])], text: m.why, slot: m.slot, ...(m.kind === 'resplit' ? { rework: true } : {}) },
          `The captain hands ${(m.units ?? []).join(', ')} to the ${role ?? 'task'} Elan.`);
        break;
      }
      case 'unit.retry-deferred': case 'unit.blocked':
        push(m.kind, { unit: m.units?.[0], slot: m.slot, reason: m.why }, m.why);
        break;
      case 'stage':
        push(/failed/u.test(m.why) ? 'node.failed' : 'node.progress', { node: m.verb, dept: m.slot ? ctx.slotRole(m.slot) : null, slot: m.slot, note: m.why });
        break;
      case 'run':
        push(/→ done\b/u.test(m.why) ? 'node.done' : 'node.failed', { node: m.slot, dept: m.slot ? ctx.slotRole(m.slot) : null, note: m.why });
        break;
      case 'reap':
        for (const u of m.units ?? []) push('node.failed', { node: u, dept: m.slot ? ctx.slotRole(m.slot) : null, slot: m.slot, note: m.why });
        push('signal.sent', { from: m.by, to: elanOf(m.slot), kind: 'reap', text: m.why });
        break;
      case 'dissolve':
        push('organ.dissolved', { reason: m.why }, m.why === STOPPED_BY_CHAT ? 'The chat was stopped — the organ dissolves.' : 'The work is done — the organ dissolves.');
        break;
      default:
        push('signal.sent', { from: m.by, to: m.slot ? elanOf(m.slot) : 'organ', kind: m.kind, text: m.why, ...(m.body ? { body: m.body } : {}), ...(m.hand ? { hand: m.hand } : {}) });
    }
  }
  return out;
}

/** One live Elan fact (the driver's): started on a slot · ended · an artifact it produced · the memory note at dissolution. */
export type ElanFact =
  | { readonly kind: 'started'; readonly placement?: CaptainPlacement; readonly slot: string; readonly elan: string; readonly role: string; readonly units: readonly string[]; readonly brain: { readonly route: string; readonly family: string; readonly channel: string; readonly model: string } | null }
  | { readonly kind: 'ended'; readonly slot: string; readonly elan: string; readonly role: string; readonly units: readonly string[]; readonly verdict: 'done' | 'failed' | 'died'; readonly reason: string; /** it was asked to end by the person */ readonly stopped?: boolean }
  | { readonly kind: 'stopped'; readonly stop: Pick<import('../team-run/run.js').TeamStop, 'ended' | 'left'> }
  | { readonly kind: 'artifact'; readonly slot: string; readonly role: string; readonly node: string; readonly artifact: import('./artifact.js').ArtifactEnvelope }
  | { readonly kind: 'refused'; readonly slot: string; readonly role: string; readonly by: 'brain' | 'door'; readonly why: string; /** the role's current Elan (null = none yet → the slot) */ readonly to?: string | null }
  | { readonly kind: 'memory'; readonly placements?: readonly CaptainPlacement[]; readonly note: OrganMemoryNote; readonly artifacts: number; readonly humanTouches: number };

/** Pure: the driver's Elan facts → organ-event@1 lines. */
export function elanEvents(facts: readonly ElanFact[], ctx: Pick<OrganEventContext, 'spec' | 'gen' | 'at' | 'seq0'>): OrganEventLine[] {
  const out: OrganEventLine[] = [];
  const push = (type: string, fields: Record<string, unknown>, say?: string): void => {
    out.push(organEventSay({ v: 1, seq: ctx.seq0 + out.length + 1, at: ctx.at, organ: ctx.spec.id, gen: ctx.gen, type, ...(say ? { say } : {}), ...fields }));
  };
  const member = (fact: TeamFact, more: Record<string, unknown>): void => {
    for (const { type, say, ...fields } of teamLines(fact, more)) push(type, fields, say);
  };
  for (const f of facts) {
    if (f.kind === 'started') {
      for (const u of f.units) member({ kind: 'started', member: f.elan, node: u,
        say: f.brain ? `${elanName(f.role)} starts ${u} on ${f.brain.route} (${f.brain.channel}).` : `${elanName(f.role)} starts ${u}.` },
      { ...(f.placement ? { placement: f.placement } : {}), dept: f.role, slot: f.slot, ...(f.brain ? { brain: f.brain } : {}) });
    } else if (f.kind === 'ended') {
      for (const u of f.units) member({ kind: 'ended', member: f.elan, node: u, how: f.stopped && f.verdict !== 'done' ? 'stopped' : f.verdict, text: f.reason }, { dept: f.role, slot: f.slot });
    } else if (f.kind === 'stopped') {
      member({ kind: 'stopped', stop: f.stop }, {});
    } else if (f.kind === 'artifact') {
      push('artifact.produced', { node: f.node, dept: f.role, slot: f.slot, envelope: f.artifact, artifact: { id: f.artifact.id, kind: f.artifact.kind, title: f.artifact.title, sub: f.artifact.path, url: f.artifact.path, ...(f.artifact.version ? { version: f.artifact.version } : {}) } });
    } else if (f.kind === 'refused') {
      // to = a tile: the role's current Elan, else the refused slot itself (a role name has no tile · #43099 §8a)
      push('signal.sent', { from: f.by, to: f.to ?? f.slot, dept: f.role, kind: `${f.by}-refused`, slot: f.slot, text: f.why });
      // ELAN-STAGE-LIVE-RUN: the slot the captain split for never got an Elan — it leaves (12-06 real run: a busy door every tick
      // re-split the four parts and the stage grew 16 empty tiles that pushed the working Elans into «+14 more»)
      push('member.left', { member: f.slot, dept: f.role, why: f.why });
    } else {
      const n = f.note;
      push('memory.saved', { placements: f.placements, lesson: n.lesson, stats: { elans: n.taskElans, artifacts: f.artifacts, humanTouches: f.humanTouches, selfFixes: n.resplits + n.reelections } }, 'The organ is gone — what it learned stays.');
    }
  }
  return out;
}
