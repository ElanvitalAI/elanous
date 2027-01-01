// RUNNER-SPLIT-APPROVAL (0.4.12 P1 · G5 mechanical split from src/graph-runner/runner.ts):
// HITL choice pinning, recorded decision claims, approved-input verification, and atomic
// `decideGraphApproval` extracted with zero behavior change.
import { createHash, randomUUID } from 'node:crypto';
import { linkSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { graphDocument } from '../../graph-v2/graph-document.js';
import { debug } from '../../debug/log.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import type { GraphNodeSpec } from '../../self-implement/graph-yaml.js';
import { assertReleaseKnownIssueWaiverApproval, KNOWN_ISSUE_ROUTE } from '../release-known-issue-waiver.js';
import { lastJsonObject } from '../runner-primitives.js';
import { ACTION_GRAPH, isFingerAuthorized } from '../finger-authorization.js';
import { EVENT_RULE_GRAPH } from '../../event-rules/policy.js';
import { checkChoices } from '../../event-rules/more/choices.js';
import type { GraphRunState } from '../runner-types.js';
import { isOpFaceSeat } from '../../seat/director-seat.js';

function stableSha256(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value) ?? 'undefined').digest('hex');
}

export type ApprovalRunReader = (graphId: string, runId: string, root: string) => GraphRunState;

/** N-way HITL: options pinned into `pending` only for 3+ declared choices, so 2-option records stay byte-identical. */
export function pendingHitlChoices(node: GraphNodeSpec | undefined): Pick<NonNullable<GraphRunState['pending']>, 'choices'> {
  return node?.kind === 'hitl' && node.hitl && node.hitl.options.length >= 3
    ? { choices: node.hitl.options.map(option => ({ key: option.key, exit: option.exit, ...(option.default === true ? { default: true } : {}) })) }
    : {};
}

/** Rule choices are fixed in the hashed graph input before the question is shown. */
export function eventRuleHitlChoices(graphId: string, input: unknown): Pick<NonNullable<GraphRunState['pending']>, 'choices'> {
  if (graphId !== EVENT_RULE_GRAPH || !input || typeof input !== 'object' || !('ruleChoices' in input)) return {};
  const choices = checkChoices((input as { ruleChoices: unknown }).ruleChoices);
  return { choices: choices.map(choice => ({ key: choice.label, exit: 'ok' })) };
}

/** Declared HITL option count of the pending node in the run's own graph snapshot (0 when unknown). */
export function snapshotHitlOptionCount(state: GraphRunState): number {
  let raw: unknown;
  try { raw = graphDocument(readFileSync(join(`${state.statePath}.graph`, 'graph.yaml'), 'utf8'), state.graphPath ?? ''); }
  catch { return 0; }
  const nodes = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>).nodes : undefined;
  const node = Array.isArray(nodes) ? nodes.find((candidate: unknown) => candidate && typeof candidate === 'object'
    && ((candidate as Record<string, unknown>).node_id ?? (candidate as Record<string, unknown>).id) === state.pending?.nodeId) : undefined;
  const hitl = node && typeof node === 'object' ? (node as Record<string, unknown>).hitl : undefined;
  const options = hitl && typeof hitl === 'object' ? (hitl as Record<string, unknown>).options : undefined;
  return Array.isArray(options) ? options.length : 0;
}

export function hitlChoiceDecision(option: { default?: boolean }): 'approved' | 'rejected' {
  // Same rule as the 2-option map: the declared default is the refusal exit.
  return option.default === true ? 'rejected' : 'approved';
}

export function approvalDecisionPath(state: GraphRunState): string {
  return `${state.statePath}.${state.path.length}.decision.json`;
}

export function applyRecordedDecision(state: GraphRunState): GraphRunState {
  if (!state.pending) return state;
  // A legacy card had no pinned input. Its claim is archived and a fresh card is issued on resume.
  if (!state.pending.inputSha256) return state;
  let recorded: { nodeId: string; decision: 'approved' | 'rejected'; outcome?: string; choice?: string; decidedBy?: string; decidedAt: string; inputSha256?: string };
  try { recorded = JSON.parse(readFileSync(approvalDecisionPath(state), 'utf8')); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return state;
    throw error;
  }
  if (recorded.nodeId !== state.pending.nodeId || !['approved', 'rejected'].includes(recorded.decision) ||
    typeof recorded.decidedAt !== 'string' || (recorded.decidedBy !== undefined && typeof recorded.decidedBy !== 'string') ||
    (recorded.outcome !== undefined && (recorded.decision !== 'approved' || recorded.outcome !== 'waived-known-issue' ||
      state.graphId !== KNOWN_ISSUE_ROUTE.graph || state.pending.nodeId !== KNOWN_ISSUE_ROUTE.approval)) ||
    (state.pending.decision && state.pending.decision !== recorded.decision) ||
    (state.pending.outcome && state.pending.outcome !== recorded.outcome) ||
    (recorded.choice !== undefined && !state.pending.choices?.some(option => option.key === recorded.choice && hitlChoiceDecision(option) === recorded.decision)) ||
    (state.pending.choices !== undefined && recorded.choice === undefined) ||
    (state.pending.choice !== undefined && state.pending.choice !== recorded.choice) ||
    (state.pending.inputSha256 !== undefined && state.pending.inputSha256 !== stableSha256(state.input)) ||
    (recorded.inputSha256 !== undefined && (recorded.inputSha256 !== stableSha256(state.input) ||
      recorded.inputSha256 !== state.pending.inputSha256))) {
    throw new Error(`approval decision mismatch: ${state.graphId}/${state.runId}`);
  }
  state.pending = { ...state.pending, ...recorded };
  return state;
}

export interface ApprovedGraphNodeInputCheck {
  graphId: string;
  runId: string;
  nodeId: string;
  /** Dot-separated path within the immutable graph run input, e.g. cloudElastic. */
  inputPath: string;
  inputSha256: string;
  maxAgeMs: number;
  root?: string;
  now?: number;
}

export interface ApprovedInputBinding {
  nodeId: string;
  inputPath: string;
  maxAgeMs: number;
}

export function approvedInputBinding(node: GraphNodeSpec): ApprovedInputBinding | undefined {
  const input = node.input && typeof node.input === 'object' && !Array.isArray(node.input)
    ? node.input as Record<string, unknown> : undefined;
  const raw = input?.approvedInput;
  if (raw === undefined) return undefined;
  if (!node.recipe.startsWith('cmd:') || !raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new Error(`invalid approved input binding: ${node.nodeId}`);
  const binding = raw as Record<string, unknown>;
  if (Object.keys(binding).sort().join(',') !== 'inputPath,maxAgeMs,nodeId' ||
    typeof binding.nodeId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(binding.nodeId) ||
    typeof binding.inputPath !== 'string' || !/^[A-Za-z][A-Za-z0-9_.-]*$/.test(binding.inputPath) ||
    !Number.isSafeInteger(binding.maxAgeMs) || (binding.maxAgeMs as number) <= 0)
    throw new Error(`invalid approved input binding: ${node.nodeId}`);
  return binding as unknown as ApprovedInputBinding;
}

export function graphInputAtPath(input: unknown, path: string): { found: boolean; value?: unknown } {
  let value = input;
  for (const key of path.split('.')) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, key)) return { found: false };
    value = (value as Record<string, unknown>)[key];
  }
  return { found: true, value };
}

/** Check the saved input, completed HITL visit, and its separate durable decision claim. */
export function hasApprovedGraphNodeInputWithReader(
  readRun: ApprovalRunReader,
  check: ApprovedGraphNodeInputCheck,
): boolean {
  try {
    const { graphId, runId, nodeId, inputSha256, maxAgeMs } = check;
    const now = check.now ?? Date.now();
    if (!/^[a-f0-9]{64}$/.test(inputSha256) || !Number.isSafeInteger(maxAgeMs) || maxAgeMs <= 0 ||
      !Number.isFinite(now) || !/^[A-Za-z][A-Za-z0-9_.-]*$/.test(check.inputPath)) return false;
    const state = readRun(graphId, runId, check.root ?? effectiveInstanceRoot());
    const pinned = graphInputAtPath(state.input, check.inputPath);
    if (!pinned.found || stableSha256(pinned.value) !== inputSha256) return false;
    const index = state.nodes.map(record => record.nodeId).lastIndexOf(nodeId);
    const record = state.nodes[index];
    if (index < 0 || !record?.ok || state.path[index] !== nodeId || record.output === undefined || !record.decidedAt) return false;
    const output = lastJsonObject(record.output);
    if (output?.outcome !== 'approved' || output.graphId !== graphId || output.runId !== runId ||
      output.nodeId !== nodeId || output.decidedAt !== record.decidedAt) return false;
    const decision = JSON.parse(readFileSync(`${state.statePath}.${index + 1}.decision.json`, 'utf8')) as
      { nodeId?: string; decision?: string; decidedAt?: string; inputSha256?: string };
    const decidedAt = Date.parse(record.decidedAt);
    return decision.nodeId === nodeId && decision.decision === 'approved' && decision.decidedAt === record.decidedAt &&
      decision.inputSha256 === stableSha256(state.input) &&
      Number.isFinite(decidedAt) && decidedAt <= now && now - decidedAt <= maxAgeMs;
  } catch { return false; }
}

export interface ExpectedGraphApprovalVisit {
  nodeId: string;
  visit: number;
  outcome?: string;
}

export function decideGraphApprovalWithReader(
  readRun: ApprovalRunReader,
  graphId: string,
  runId: string,
  decision: 'approved' | 'rejected',
  by?: string,
  root = effectiveInstanceRoot(),
  expected?: ExpectedGraphApprovalVisit,
  choice?: string,
): GraphRunState {
  const state = readRun(graphId, runId, root);
  if (state.status !== 'awaiting-approval' || !state.pending || state.growthPark || state.pending.decision ||
      (expected && (state.dryRun || state.pending.nodeId !== expected.nodeId || state.path.at(-1) !== expected.nodeId ||
        !Number.isSafeInteger(expected.visit) || expected.visit < 1 ||
        state.path.filter(node => node === expected.nodeId).length !== expected.visit))) {
    throw new Error(`run is not awaiting an undecided approval: ${graphId}/${runId}`);
  }
  if (by !== undefined && !by.trim()) throw new Error('approver name must not be empty');
  if (!state.pending.inputSha256 || state.pending.inputSha256 !== stableSha256(state.input))
    throw new Error(`approval input changed since card was shown: ${graphId}/${runId}`);
  const input = state.input as { ownCall?: unknown; needsFinger?: unknown; ruleChoiceOwnCalls?: unknown } | undefined;
  const choiceOwnCall = Array.isArray(input?.ruleChoiceOwnCalls) && input.ruleChoiceOwnCalls.includes(choice);
  const ownCall = (graphId === ACTION_GRAPH && input?.ownCall === true) || (graphId === EVENT_RULE_GRAPH && (input?.needsFinger === true || choiceOwnCall));
  if (decision === 'approved' && ownCall && !isFingerAuthorized(graphId, runId, state.pending.nodeId, state.pending.inputSha256)) {
    throw new Error('phone finger required');
  }
  const outcome = expected?.outcome;
  const choices = state.pending.choices;
  const pendingNodeId = state.pending.nodeId;
  if (!choices && snapshotHitlOptionCount(state) >= 3) {
    debug.log('graph.approval', 'choice-refused', { graphId, runId, nodeId: pendingNodeId, reason: 'choices-unpinned', decision }, { level: 'warn' });
    throw new Error(`HITL node ${pendingNodeId} paused before its choices were pinned; resume the run once to pin them, then answer with --choice`);
  }
  const refuseChoice = (reason: string, message: string): never => {
    debug.log('graph.approval', 'choice-refused', { graphId, runId, nodeId: pendingNodeId, reason, decision,
      ...(choice === undefined ? {} : { choice }), options: choices?.length ?? 0 }, { level: 'warn' });
    throw new Error(message);
  };
  let chosen: { key: string; exit: string; default?: boolean } | undefined;
  if (choice !== undefined) {
    if (!choices) refuseChoice('no-choices', `HITL choice applies only to nodes with 3+ declared options: ${pendingNodeId}`);
    if (outcome !== undefined) refuseChoice('outcome-conflict', 'a HITL choice cannot be combined with a named approval outcome');
    chosen = choices!.find(option => option.key === choice);
    if (!chosen) refuseChoice('unknown-choice', `unknown HITL choice '${choice}' at ${pendingNodeId}; choose one of: ${choices!.map(option => option.key).join(', ')}`);
    if (hitlChoiceDecision(chosen!) !== decision)
      refuseChoice('decision-conflict', `HITL choice '${choice}' records ${hitlChoiceDecision(chosen!)}, not ${decision}`);
  } else if (choices) {
    refuseChoice('choice-required', `HITL node ${pendingNodeId} has ${choices.length} options; choose one with --choice <key>: ${choices.map(option => option.key).join(', ')}`);
  }
  if (outcome !== undefined) {
    if (decision !== 'approved' || outcome !== KNOWN_ISSUE_ROUTE.outcome || graphId !== KNOWN_ISSUE_ROUTE.graph ||
      state.pending.nodeId !== KNOWN_ISSUE_ROUTE.approval || !isOpFaceSeat(by))
      throw new Error('named approval outcome is unavailable for this graph, node, or approver');
    assertReleaseKnownIssueWaiverApproval(state, root);
  }
  const recorded = { nodeId: state.pending.nodeId, decision, ...(outcome === undefined ? {} : { outcome }), ...(chosen === undefined ? {} : { choice: chosen.key }), ...(by === undefined ? {} : { decidedBy: by }),
    decidedAt: new Date().toISOString(), inputSha256: state.pending.inputSha256 };
  // A card can claim only the visit it names; never derive a later visit's claim path from a fresh read.
  const decisionPath = approvalDecisionPath(state);
  const temporary = `${decisionPath}.${randomUUID()}.tmp`;
  writeFileSync(temporary, JSON.stringify(recorded) + '\n', { flag: 'wx' });
  try {
    // Hard-link creation is atomic across processes: only the first approver can claim this visit.
    linkSync(temporary, decisionPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error(`run is not awaiting an undecided approval: ${graphId}/${runId}`);
    }
    throw error;
  } finally {
    unlinkSync(temporary);
  }
  return applyRecordedDecision(state);
}
