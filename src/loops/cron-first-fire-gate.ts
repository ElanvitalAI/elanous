// WEAVE-CRON-FIRST-FIRE-GATE (0.4.12 P0 · 내부 문서 `WORKFLOW-CANVAS` §13-2 · GRAPH-SCHEDULER §1-3).
//
// §13-2: «외부 발신·쓰기 트리거가 새로 생길 때만 첫 실행 전에 사람이 확인». The event doors (④ HOOK-IN · ⑤ MCP) already hold
// a write / external-send first firing for a person (src/mcp/mcp-trigger.ts · src/els/webhook-in.ts). A schedule (cron) row
// fired straight into a run — the one door without the gate. This module is that gate for the clock, with the same contract:
//   · risk class `read | write | external-send` · read fires untouched (E1);
//   · the approval binds an exact pairing (trigger key · cron · risk class) — re-pointing the time or widening the risk asks again;
//   · no person channel / no answer = held (fail closed) — the window is skipped, nothing runs, the next window asks again.
// No grandfathering — exactly like the event doors: any write / external-send pairing without a recorded «yes» asks on its next
// firing, including rows that existed before the gate (nothing can prove which pairing ran before). `eln wf confirm-first-fire`
// lets a person allow a row ahead of its window.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { askFirstFiringByCard, firstFiringCardRef, type FirstFiringCardLedger } from '../decisions/first-firing-card.js';
import { withFileLockSync } from '../storage/file-lock.js';

export type CronFireDanger = 'read' | 'write' | 'external-send';

/** One person question for the first firing of a write / external-send schedule row. */
export interface CronFirstFireRequest {
  readonly triggerKey: string;
  readonly workflowName: string;
  readonly nodeId: string;
  readonly cron: string;
  readonly danger: CronFireDanger;
  /** The nodes that make it write / send — what the person is asked to allow. */
  readonly because: readonly string[];
}
export type AskCronFirstFire = (request: CronFirstFireRequest) => Promise<'approve' | 'deny' | 'timeout'>;

export type CronFirstFireDecision =
  | { readonly fire: true; readonly reason: 'read-only' | 'approved' | 'approved-now' }
  | { readonly fire: false; readonly reason: 'first-fire-person-denied' | 'first-fire-person-timeout'; readonly request: CronFirstFireRequest };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** Workflow node keys that send something outside the system (§13-2 «외부 발신»). */
const SEND_KEYS = ['cft'] as const;
/** Node keys that only read, decide or reshape inside the run. Anything else (bash · skill · task · subworkflow · a kind added
 *  later) may write, so it counts as write until it is listed here — the gate fails closed, never open. */
const READ_KEYS = ['prompt', 'set', 'if', 'switch', 'filter', 'template', 'extract', 'classify', 'iteration', 'knowledge', 'approval',
  'scheduleTrigger', 'webhookTrigger', 'discordTrigger', 'telegramTrigger', 'manualTrigger', 'chatTrigger'] as const;
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const META_KEYS = new Set(['id', 'name', 'label', 'description', 'depends_on', 'dependsOn', 'when', 'retry', 'timeout', 'config', 'notes', 'continue_on_error', 'onError']);

/**
 * Risk class of what a schedule row feeds, from the workflow definition it fires:
 *  · `http` with a non-read method · a `cft` call (capability function tools post/push/notify) → external-send
 *  · `http` GET and the read keys above → read
 *  · any other node kind (bash · skill · task · subworkflow · unknown) → write
 */
export function workflowCronDanger(definition: { readonly nodes: readonly unknown[] }): { danger: CronFireDanger; because: string[] } {
  const send: string[] = [];
  const write: string[] = [];
  for (const raw of definition.nodes) {
    if (!isObj(raw)) continue;
    const id = String(raw.id ?? '?');
    const http = isObj(raw.http) ? raw.http : undefined;
    if (http && !READ_METHODS.has(String(http.method ?? 'GET').toUpperCase())) send.push(`${id} (http ${String(http.method).toUpperCase()})`);
    for (const key of SEND_KEYS) if (raw[key] !== undefined) send.push(`${id} (${key} ${String(raw[key])})`);
    const kinds = Object.keys(raw).filter(key => !META_KEYS.has(key) && key !== 'http' && !(SEND_KEYS as readonly string[]).includes(key));
    for (const kind of kinds) if (!(READ_KEYS as readonly string[]).includes(kind)) write.push(`${id} (${kind}${typeof raw[kind] === 'string' ? ` ${String(raw[kind])}` : ''})`);
  }
  if (send.length) return { danger: 'external-send', because: send };
  if (write.length) return { danger: 'write', because: write };
  return { danger: 'read', because: [] };
}

interface PairingRow { cron: string; danger: CronFireDanger; at: string; by: string }

export function cronFirstFireRecordPath(root: string): string {
  return join(resolve(root), 'cron-trigger-first-firing.json');
}

function readRecord(root: string): Record<string, PairingRow> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(cronFirstFireRecordPath(root), 'utf8'));
    return isObj(parsed) ? parsed as Record<string, PairingRow> : {};
  } catch { return {}; }
}

/** The time a schedule trigger node fires on (cron expression, or `interval:<ms>`) — one half of the approval pairing. */
export function scheduleCronOf(node: unknown): string {
  const schedule = isObj(node) && isObj(node.scheduleTrigger) ? node.scheduleTrigger : {};
  return schedule.type === 'cron' && typeof schedule.cron === 'string' ? schedule.cron : `interval:${String(schedule.interval ?? '?')}`;
}

/** The schedule row's identity: workflow ⊕ its trigger node (the same key the daemon emits on). */
export const cronTriggerKey = (workflowName: string, nodeId: string): string => `schedule:${workflowName}:${nodeId}`;

function approved(root: string, triggerKey: string, cron: string, danger: CronFireDanger): boolean {
  const row = readRecord(root)[triggerKey];
  return !!row && row.cron === cron && row.danger === danger;
}

/** Record the person's «yes» for exactly this pairing (the card answer and the CLI confirm both land here). One lock around
 *  read → merge → rename, so two approvals of different rows never lose each other. */
export function approveCronFirstFire(root: string, input: { triggerKey: string; cron: string; danger: CronFireDanger; by: string; at?: string }): void {
  approveMany(root, [input]);
}

function approveMany(root: string, inputs: readonly { triggerKey: string; cron: string; danger: CronFireDanger; by: string; at?: string }[]): void {
  const dir = resolve(root);
  mkdirSync(dir, { recursive: true });
  const path = cronFirstFireRecordPath(dir);
  withFileLockSync(`${path}.lock`, () => {
    const record = readRecord(dir);
    for (const input of inputs) record[input.triggerKey] = { cron: input.cron, danger: input.danger, by: input.by, at: input.at ?? new Date().toISOString() };
    const tmp = `${path}.${createHash('sha256').update(`${process.pid}:${Date.now()}:${Math.random()}`).digest('hex').slice(0, 8)}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`);
    renameSync(tmp, path);
  });
}

// ─── the person channel: the decision ledger card («Needs you») — shared with the event doors ─────────────────────────
/** One ref per exact pairing — the same row with the same time and risk never gets a second card. */
export const cronFirstFireCardRef = (request: Pick<CronFirstFireRequest, 'triggerKey' | 'cron' | 'danger'>): string =>
  firstFiringCardRef('cron', request.triggerKey, request.cron, request.danger);

/** The default person channel: answered card → its answer · no answer yet → one card (deduped) and `timeout` (held). */
export function cardAsk(root: string, ledger?: FirstFiringCardLedger): AskCronFirstFire {
  return request => askFirstFiringByCard(root, {
    ref: cronFirstFireCardRef(request),
    title: `${request.workflowName} — 예약 실행(${request.cron}) 첫 발화 확인`,
    situation: `${request.workflowName} 의 예약(${request.cron})이 처음 실행되려 한다.`,
    why: `${request.danger === 'external-send' ? '밖으로 보내는' : '쓰는'} 노드: ${request.because.join(', ')}`,
    raisedBy: 'workflow-cron-gate',
  }, ledger);
}

/** Decide one schedule firing: read → fire · approved pairing → fire · ran before the gate → fire (and remember) · else ask. */
export async function checkCronFirstFire(input: {
  readonly root: string;
  readonly workflowName: string;
  readonly nodeId: string;
  readonly cron: string;
  readonly definition: { readonly nodes: readonly unknown[] };
  readonly ask?: AskCronFirstFire;
  readonly now?: () => Date;
}): Promise<CronFirstFireDecision> {
  const { danger, because } = workflowCronDanger(input.definition);
  if (danger === 'read') return { fire: true, reason: 'read-only' };
  const triggerKey = cronTriggerKey(input.workflowName, input.nodeId);
  if (approved(input.root, triggerKey, input.cron, danger)) return { fire: true, reason: 'approved' };
  const at = (input.now ?? (() => new Date()))().toISOString();
  const request: CronFirstFireRequest = { triggerKey, workflowName: input.workflowName, nodeId: input.nodeId, cron: input.cron, danger, because };
  const answer = input.ask ? await input.ask(request) : 'timeout';
  if (answer === 'approve') {
    approveCronFirstFire(input.root, { triggerKey, cron: input.cron, danger, by: 'person', at });
    return { fire: true, reason: 'approved-now' };
  }
  return { fire: false, reason: answer === 'deny' ? 'first-fire-person-denied' : 'first-fire-person-timeout', request };
}
