// WEAVE-ORGAN-SUPERVISOR (0.4.13 · 내부 문서 `WEAVE-DYNAMIC-ELAN` §2e · §9-3): an organ's captain supervises the weave that
// called it — within a permission the weave head grants, through the ARG door, and with a person in front of every outside effect.
//
// S: the captain already aggregates its parts (aggregate@1) and knows when a check failed; the weave that called the organ
//    (WEAVE-ORGAN-NODE) is where a «check the sources» step would help.
// C: an organ editing a weave by default is a structural write nobody granted; an organ adding an outside effect (send · publish ·
//    order) is never the organ's call. 대표 §9-3 권고: permission default 0 · a chip on the weave head grants it.
// Q: how does a captain proposal reach the weave without a new door and without touching the canonical weave?
// A: (1) the chip = a `supervisors:` row `loop:<organ>-captain@1` on the weave (role primary · scope run · requires elanous.dev/arg
//    · authority holds the operation) — checked by the ARG door's own rule (graph-runner/arg-authority.ts argAuthorizes);
//    (2) the proposal's node class comes from a closed table (graphs/policies/weave-captain-supervision.yaml): external → one
//    decision card, never applied; internal at tier L0 (read-only types) → applied RUN-LOCAL (a copy of the weave for this run,
//    checked by the apply gate — v2 schema ⊕ lowering); anything else → a card. The canonical weave file is never written here
//    (freezing a run-local change is a person's [적용] · CANVAS-EDIT-DIFF · §9-2). Every decision is one ledger row.
//
// 세 얼굴: 관측 = `<root>/graph-supervisors/weave-captain-proposals.jsonl` (one row per proposal · disposition · why) / 판단 근거 = the
//          weave head's supervisors row ⊕ the policy table / 수복과 인계 = refused → the weave unchanged, the reason in the row ·
//          external → a decision card the owner answers.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml, parseDocument, isMap as isYamlMap, isSeq, YAMLMap } from 'yaml';
import { argAuthorizes, ARG_EXTENSION } from '../../graph-runner/arg-authority.js';
import { DEFAULT_APPLY_CHECKS, diffGraphV2 } from '../../graph-v2/author/apply-history.js';
import { resolveGraphUnit } from '../../self-implement/graph-unit-resolver.js';
import type { AggregateResult } from './aggregate-package.js';

const REPO = join(import.meta.dir, '..', '..', '..');
export const WEAVE_CAPTAIN_POLICY_PATH = join(REPO, 'graphs', 'policies', 'weave-captain-supervision.yaml');

export interface WeaveCaptainPolicy {
  readonly externalTypes: readonly string[];
  readonly notify: { readonly type: string; readonly internalTo: readonly string[] };
  readonly store: { readonly type: string; readonly externalScopes: readonly string[] };
  readonly l0Types: readonly string[];
  readonly onAggregateCheckFailed: { readonly operation: string; readonly type: string; readonly idSuffix: string };
}

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const words = (v: unknown, at: string): string[] => {
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string' && x.trim())) throw new Error(`weave-captain-supervision: ${at} must be a list of words`);
  return v as string[];
};
const word = (v: unknown, at: string): string => { if (typeof v !== 'string' || !v.trim()) throw new Error(`weave-captain-supervision: ${at} required`); return v; };

export function loadWeaveCaptainPolicy(path = WEAVE_CAPTAIN_POLICY_PATH): WeaveCaptainPolicy {
  const raw = parseYaml(readFileSync(path, 'utf8')) as Record<string, unknown>;
  const effects = isMap(raw?.effects) ? raw.effects : {};
  const notify = isMap(effects.notify) ? effects.notify : {};
  const store = isMap(effects.store) ? effects.store : {};
  const proposals = isMap(raw?.proposals) ? raw.proposals : {};
  const agg = isMap(proposals['aggregate-check-failed']) ? proposals['aggregate-check-failed'] : {};
  return {
    externalTypes: words(effects.external_types, 'effects.external_types'),
    notify: { type: word(notify.type, 'effects.notify.type'), internalTo: words(notify.internal_to, 'effects.notify.internal_to') },
    store: { type: word(store.type, 'effects.store.type'), externalScopes: words(store.external_scopes, 'effects.store.external_scopes') },
    l0Types: words(raw?.l0_types, 'l0_types'),
    onAggregateCheckFailed: { operation: word(agg.operation, 'proposals.aggregate-check-failed.operation'), type: word(agg.type, 'proposals.aggregate-check-failed.type'),
      idSuffix: word(agg.id_suffix, 'proposals.aggregate-check-failed.id_suffix') },
  };
}

/** A node the captain proposes (v2 node shape: id · type · optional to/scope for notify/store). */
export interface ProposedNode { readonly id: string; readonly type: string; readonly to?: string; readonly scope?: string; readonly with?: Readonly<Record<string, unknown>> }
export interface CaptainProposal {
  readonly organ: string;
  /** The weave node that called the organ (`call: organ:<id>@^1`) — the proposal goes after it on its `done` exit. */
  readonly after: string;
  readonly operation: string;
  readonly node: ProposedNode;
  readonly why: string;
}

/** External effect = the closed table, never a flag the proposer sets. */
export function isExternalEffect(node: ProposedNode, policy: WeaveCaptainPolicy): boolean {
  if (policy.externalTypes.includes(node.type)) return true;
  if (node.type === policy.notify.type) return !policy.notify.internalTo.includes(node.to ?? '');
  if (node.type === policy.store.type) return policy.store.externalScopes.includes(node.scope ?? '');
  return false;
}

export const captainRef = (organ: string): `loop:${string}@1` => `loop:${organ}-captain@1`;

/** The captain's proposal from its own aggregate@1 result: a failed package check → a source check after the organ node. */
export function captainProposalFromAggregate(organ: string, organNode: string, aggregate: Pick<AggregateResult, 'checks'>, policy: WeaveCaptainPolicy): CaptainProposal | null {
  const failed = aggregate.checks.filter((c) => !c.ok);
  if (!failed.length) return null;
  const p = policy.onAggregateCheckFailed;
  return { organ, after: organNode, operation: p.operation, node: { id: `${organNode}-${p.idSuffix}`, type: p.type },
    why: `aggregate@1 check failed: ${failed.map((c) => `${c.id} (${c.detail})`).join(' · ')}` };
}

export type CaptainDecision =
  | { readonly disposition: 'refused'; readonly why: string }
  | { readonly disposition: 'card'; readonly decision: string; readonly why: string }
  | { readonly disposition: 'applied-run-local'; readonly tier: 'L0'; readonly weaveYaml: string; readonly why: string };

export interface CaptainDecisionPorts {
  /** One decision card for an outside effect (live = the decision ledger · same ref → same card). */
  readonly raiseCard: (card: { readonly ref: string; readonly title: string; readonly situation: string; readonly problem: string }) => { readonly id: string } | { readonly refused: string };
  /** Ledger root (`<root>/graph-supervisors/weave-captain-proposals.jsonl`). */
  readonly root: string;
  readonly now?: () => Date;
  readonly policy?: WeaveCaptainPolicy;
}

/** The chip on the weave head: the supervisors row of this organ's captain (null = none · default). */
export function captainChip(weaveYaml: string, organ: string): { role: string; scope: string; requires: string[]; authority: string[] } | null {
  const doc = parseYaml(weaveYaml) as Record<string, unknown> | null;
  const rows = Array.isArray(doc?.supervisors) ? doc!.supervisors as unknown[] : [];
  const row = rows.find((r) => isMap(r) && r.ref === captainRef(organ));
  if (!isMap(row)) return null;
  const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  return { role: String(row.role ?? ''), scope: String(row.scope ?? ''), requires: list(row.requires), authority: list(row.authority) };
}

/** The weave for this run with the proposed node after `after` on its done exit (the canonical text is not touched). */
export function runLocalWeave(weaveYaml: string, proposal: CaptainProposal): string {
  const doc = parseDocument(weaveYaml);
  const nodes = doc.get('nodes'); const edges = doc.get('edges');
  if (!isSeq(nodes) || !isSeq(edges)) throw new Error('weave has no nodes/edges list');
  const ids = nodes.items.map((n) => (isYamlMap(n) ? String(n.get('id')) : ''));
  if (!ids.includes(proposal.after)) throw new Error(`no node ${proposal.after} in the weave`);
  // the captain supervises only where its own organ was called: `after` must be this organ's `call: organ:<id>@…` node
  const afterNode = nodes.items[ids.indexOf(proposal.after)];
  const call = isYamlMap(afterNode) ? String(afterNode.get('call') ?? '') : '';
  const prefix = `organ:${proposal.organ}@`;
  if (!call.startsWith(prefix) || !/^\^?\d+$/u.test(call.slice(prefix.length))) throw new Error(`${proposal.after} is not the node that called organ ${proposal.organ} (call: ${call || 'none'})`);
  if (ids.includes(proposal.node.id)) throw new Error(`node id ${proposal.node.id} is taken`);
  const out = edges.items.find((e) => isYamlMap(e) && e.get('from') === proposal.after && e.get('on') === 'outcome') as YAMLMap | undefined;
  const map = out?.get('map');
  if (!out || !isYamlMap(map) || typeof map.get('done') !== 'string') throw new Error(`${proposal.after} has no outcome map with a done exit to insert after`);
  const next = map.get('done') as string;
  map.set('done', proposal.node.id);
  const terminals = doc.get('terminal');
  // a check that fails must never continue down the success path: the weave needs a `failed` terminal for it
  if (!(isSeq(terminals) && terminals.items.some((t) => String((t as { value?: unknown })?.value ?? t) === 'failed')))
    throw new Error('the weave has no failed terminal — a failing check would continue down the success path');
  const failedTarget = 'failed';
  // the node's own exits: a verb unit's declared exits (done → the old successor · every other exit → failed)
  let exits = ['ok', 'failed'];
  try { exits = [...(resolveGraphUnit(`verb-${proposal.node.type}@^1`, join(REPO, 'graphs', 'weave.yaml')).template.unit?.exits ?? exits)]; } catch { /* not a verb */ }
  const success = exits.includes('done') ? 'done' : 'ok';
  const node = doc.createNode({ id: proposal.node.id, type: proposal.node.type, ...(proposal.node.with ? { with: proposal.node.with } : {}) }); (node as YAMLMap).flow = true;
  nodes.items.splice(ids.indexOf(proposal.after) + 1, 0, node);
  const edge = doc.createNode({ from: proposal.node.id, on: 'outcome', map: Object.fromEntries(exits.map((e) => [e, e === success ? next : failedTarget])) }); (edge as YAMLMap).flow = true;
  edges.items.splice(edges.items.indexOf(out) + 1, 0, edge);
  return doc.toString({ lineWidth: 0 });
}

/**
 * Decide one captain proposal for the weave that called the organ: no chip / chip without the operation → refused (weave
 * unchanged) · external effect → a card · L0 internal → applied run-local after the apply gate · other internal → a card.
 */
export function decideCaptainProposal(weaveYaml: string, proposal: CaptainProposal, ports: CaptainDecisionPorts): CaptainDecision {
  const policy = ports.policy ?? loadWeaveCaptainPolicy();
  const at = (ports.now ?? (() => new Date()))().toISOString();
  const graphId = (() => { const d = parseYaml(weaveYaml) as { graph?: { id?: unknown } } | null; return typeof d?.graph?.id === 'string' ? d.graph.id : '?'; })();
  const record = (d: CaptainDecision): CaptainDecision => {
    mkdirSync(join(ports.root, 'graph-supervisors'), { recursive: true });
    appendFileSync(join(ports.root, 'graph-supervisors', 'weave-captain-proposals.jsonl'), `${JSON.stringify({ at, weave: graphId, organ: proposal.organ,
      by: captainRef(proposal.organ), operation: proposal.operation, node: proposal.node, after: proposal.after, proposalWhy: proposal.why,
      disposition: d.disposition, why: d.why, ...('decision' in d ? { decision: d.decision } : {}) })}\n`);
    return d;
  };
  const chip = captainChip(weaveYaml, proposal.organ);
  if (!chip) return record({ disposition: 'refused', why: `the weave head grants ${captainRef(proposal.organ)} no supervisor chip (default: none)` });
  if (!argAuthorizes({ role: chip.role as never, scope: chip.scope as never, requires: chip.requires, authority: chip.authority as never }, proposal.operation)) {
    return record({ disposition: 'refused', why: `the chip does not authorize ${proposal.operation} (needs role primary · scope run · requires ${ARG_EXTENSION} · authority ${proposal.operation}; has ${chip.role} · ${chip.scope} · [${chip.requires.join(',')}] · [${chip.authority.join(',')}])` });
  }
  const card = (why: string): CaptainDecision => {
    const raised = ports.raiseCard({ ref: `weave-captain:${graphId}:${proposal.after}:${proposal.node.id}`, title: `${proposal.organ} captain proposes ${proposal.node.type} ${proposal.node.id}`,
      situation: `The ${proposal.organ} organ's captain supervises weave ${graphId} and proposes a ${proposal.node.type} node after ${proposal.after}.`, problem: `${why} — ${proposal.why}` });
    return 'id' in raised ? record({ disposition: 'card', decision: raised.id, why }) : record({ disposition: 'refused', why: `${why}; the card could not be raised: ${raised.refused}` });
  };
  if (isExternalEffect(proposal.node, policy)) return card('an outside effect is the owner\'s call — a card, never applied by the captain');
  if (!policy.l0Types.includes(proposal.node.type)) return card(`${proposal.node.type} is above tier L0 (${policy.l0Types.join(' · ')}) — the owner decides`);
  let next: string;
  try { next = runLocalWeave(weaveYaml, proposal); }
  catch (error) { return record({ disposition: 'refused', why: `cannot place the node: ${error instanceof Error ? error.message : String(error)}` }); }
  const diff = diffGraphV2(parseYaml(weaveYaml), parseYaml(next));
  const issues = DEFAULT_APPLY_CHECKS.flatMap((check) => check.run({ graphId, baseYaml: weaveYaml, nextYaml: next, diff }));
  if (issues.length) return record({ disposition: 'refused', why: `the run-local weave fails the apply gate: ${issues.map((i) => `${i.check} ${i.path}: ${i.message}`).join('; ')}` });
  return record({ disposition: 'applied-run-local', tier: 'L0', weaveYaml: next, why: `L0 ${proposal.node.type} after ${proposal.after} for this run (the canonical weave is unchanged · freezing is the owner's [적용])` });
}
