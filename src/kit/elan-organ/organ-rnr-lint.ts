// RNR-LEDGER-SYNC-TC-SPACE (대표 12-19 07:5x «TC 관련 서브 조율자들이 TC 스페이스 아래에 있어야 하는데 리셋됐다 · 판올림 때 리셋인지
// els 어딘가 R&R 이 있어서인지»).
//
// S: three ledgers named «who belongs where» and drifted apart — graphs/policies/liaison-map.yaml `up:` (BRD · DSP · RUN-DOCTOR ·
//    BOTTLENECK-DOCTOR · TRAIN-MANAGER · GATE-DESK → TC since 12-17/12-18) · graphs/loop-agents/_organs/<id>/organ.yaml members (the OP
//    organ still carried bottleneck-doctor ⊕ run-doctor from 12-09 · run-doctor sat in both) · and the els view tabs (a 12-09 snapshot
//    in <state>/els/loop-view-tabs.json reopened in OP / SUP at every rail and els start — fixed in src/loops/trigger-cli.ts).
// C: no check compared them, so every re-org landed in one ledger and the others kept the old picture.
// A: liaison-map `up:` is the one source (대표 08:3x «중복된 원장은 제거 · 신호가 엇갈리게 만드는 것을 빼라»): the view tab space is
//    DERIVED (src/kit/supervisor-index/owners.ts upSpace · the cache keeps no space) and agent.yaml `space:` is only an exception.
//    This lint refuses (a) a resident member of an R&R organ whose liaison up is another owner (b) agent.yaml `space:` that only
//    repeats the derived value (space-duplicate — delete the line) (c) a child of a space-bound owner (TC) whose effective space is
//    not that owner's space (d) a child of a complete owner (TC = the flow owner, 12-18) missing from its organ, or with no
//    agent.yaml at all (child-no-agent — a liaison row nobody runs).
//    An agent that convenes an organ of its own (UX · MK super Elans) is its own organ, not a member — skipped by (b)–(d).
//    The MK/UX organs borrow DSP and RUN-DOCTOR as doors (eln work next --seat MK) — they are not R&R organs, not checked here.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { readAgents, upSpace } from '../supervisor-index/owners.js';
import { repoLiaisonSource } from './liaison-members.js';
import { parseOrganSpec } from './spec.js';

/** The organs whose members ARE the R&R (organ id → liaison owner) · `space` = the els space every child must sit in ·
 *  `complete` = every liaison child must be a member. Not policy numbers — the shape of the decree (OP · TC · 12-17/12-18). */
export const RNR_ORGANS: Readonly<Record<string, { readonly owner: string; readonly space?: string; readonly complete?: boolean }>> = {
  op: { owner: 'OP' },
  tc: { owner: 'TC', space: 'TC', complete: true },
  // GRD-SPACE-ORG-RENAME (대표 12-21): the guardian space — every loop child of GUARDIAN (WATCH · DUTY · MEMORY · TRIGGER) sits in GRD ·
  // no organ.yaml yet (members empty) and HEAL runs inside the guardian body (no agent.yaml) — so not `complete`.
  grd: { owner: 'GUARDIAN', space: 'GRD' },
};

export interface OrganRnrInput {
  /** liaison-map actors (address → up · kind). */
  readonly actors: Readonly<Record<string, { readonly up?: string; readonly kind?: string }>>;
  /** organ id → resident members (agent ids · role). */
  readonly organs: Readonly<Record<string, ReadonlyArray<{ readonly role: string; readonly agent: string }>>>;
  /** loop agents (id · address · declared space). */
  readonly agents: ReadonlyArray<{ readonly id: string; readonly address: string; readonly space?: string | null }>;
}
export interface OrganRnrError { readonly code: 'organ-member-up' | 'space-duplicate' | 'child-space' | 'child-not-member' | 'child-no-agent'; readonly line: string }

export function lintOrganRnr(i: OrganRnrInput): OrganRnrError[] {
  const errors: OrganRnrError[] = [];
  const byId = new Map(i.agents.map(a => [a.id, a]));
  const byAddress = new Map(i.agents.map(a => [a.address.toUpperCase(), a]));
  const all = i.agents.map(a => ({ address: a.address.toUpperCase(), space: a.space ? a.space.toUpperCase() : null }));
  // an agent that convenes the organ named after its own address (ux-super-agent → organ ux) IS that organ — not a member to check.
  // (Convening some other organ — dsp captains a task organ — does not exempt it.)
  const conveners = new Set(Object.entries(i.organs).flatMap(([organ, ms]) => ms.filter(m => m.role === 'convener' && byId.get(m.agent)?.address.toUpperCase() === organ.toUpperCase()).map(m => m.agent)));
  for (const [organ, rule] of Object.entries(RNR_ORGANS)) {
    const members = i.organs[organ] ?? [];
    for (const m of members) {
      if (m.role === 'convener') continue;
      const address = byId.get(m.agent)?.address.toUpperCase() ?? m.agent.toUpperCase();
      const up = i.actors[address]?.up;
      if (up && up !== rule.owner) errors.push({ code: 'organ-member-up', line: `organ ${organ}: member ${m.agent} (${address}) climbs to ${up} in liaison-map, not ${rule.owner} — move it to the ${up} organ` });
    }
    const children = Object.entries(i.actors).filter(([, a]) => a.up === rule.owner && a.kind === 'loop').map(([address]) => address);
    for (const address of children) {
      const agent = byAddress.get(address);
      if (!agent) { if (rule.complete) errors.push({ code: 'child-no-agent', line: `${address} climbs to ${rule.owner} (liaison-map kind loop) but no agent.yaml has that address — run it or drop the row` }); continue; }
      if (conveners.has(agent.id)) continue;
      const derived = upSpace({ up: rule.owner }, all) ?? rule.owner;
      if (agent.space && agent.space.toUpperCase() === derived) errors.push({ code: 'space-duplicate', line: `${address} (${agent.id}) agent.yaml space ${agent.space} repeats the liaison-map derivation — delete the space: line` });
      const effective = (agent.space ?? derived).toUpperCase();
      if (rule.space && effective !== rule.space) errors.push({ code: 'child-space', line: `${address} (${agent.id}) climbs to ${rule.owner} but sits in ${effective} — want ${rule.space}` });
      if (rule.complete && !members.some(m => m.agent === agent.id)) errors.push({ code: 'child-not-member', line: `${address} (${agent.id}) climbs to ${rule.owner} but is not a member of organ ${organ}` });
    }
  }
  return errors;
}

/** The shipped tree's input (liaison-map · organ.yaml files · agent.yaml files). */
export function shippedOrganRnrInput(repo: string): OrganRnrInput {
  const map = parse(readFileSync(join(repo, 'graphs', 'policies', 'liaison-map.yaml'), 'utf8')) as { actors?: Record<string, { up?: string; kind?: string }> };
  const organs: Record<string, Array<{ role: string; agent: string }>> = {};
  // ORGAN-MEMBERS-FROM-LIAISON: the members as the organ loader builds them (members_from generated from liaison-map) · `borrow:`
  // helpers are doors, not members — left out. Every organ is read (an organ's convener is its own organ — UX · MK).
  const dir = join(repo, 'graphs', 'loop-agents', '_organs');
  const liaison = repoLiaisonSource(repo, null);
  for (const id of readdirSync(dir).filter(n => existsSync(join(dir, n, 'organ.yaml')))) {
    const { spec } = parseOrganSpec(readFileSync(join(dir, id, 'organ.yaml'), 'utf8'), liaison);
    organs[id] = (spec?.members ?? []).filter(m => m.kind === 'resident' && m.agent && !m.borrowed).map(m => ({ role: m.role, agent: m.agent! }));
  }
  return { actors: map.actors ?? {}, organs, agents: readAgents(repo).map(a => ({ id: a.id, address: a.address, space: a.space ?? null })) };
}
