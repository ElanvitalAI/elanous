// WEAVE-ELAN-NODE (0.4.12 P1 · 내부 문서 `WEAVE-DYNAMIC-ELAN` §1 ⓑ «세포 노드» · §6): a weave node `kind: subgraph · call:
// elan:<template>@^1` runs ONE task Elan — no new node kind, no new engine, no new execution path.
//
// S: a task Elan (src/loop-agent/v5 · `eln elan run <template>`) could be started only from the CLI or inside an organ; the hire
//    wizard's «hire as node» (CANVAS-HIRE-ELAN) already writes `call: elan:<id>@^1` into a weave, and nothing resolved it.
// C: the cell node must hand the Elan its goal, wait for its end and give its envelope back — and an Elan that dies must not
//    look like a success.
// Q: how does the existing unit path (resolver → child runGraph → exit map → unitCalls) reach startElan?
// A: a resolver branch `elan:` (sibling of `organ:` · runner/organ-unit.ts) turns the call into a one-node component unit
//    (graphs/loop-agents/_shared/elan-unit-frame.yaml) whose node is the in-process handler `handler:elan-unit`. The handler opens
//    the template through the template door (elan-cli.ts openTemplateElan = lint · world · ledger · startElan) with the node's goal,
//    awaits the end: done → exit done with the artifact envelopes · failed / died (the end promise rejects) / refused → exit failed
//    with the reason. A template that is missing, does not lint, or is not `mode: task` is refused when the weave loads.
//
// 세 얼굴: 관측 = the child run ledger ⊕ the parent `unitCalls` row (`childRunId = elan:<template>#<instance>` · `graphRunId`) ⊕ the
//          Elan's own ledger row / 판단 근거 = the template's agent.yaml (lintAgentDir) ⊕ the Elan's verdict / 수복과 인계 = a death or a
//          refusal is the `failed` exit with its reason — the weave's failed edge takes it, never a silent done.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { lintAgentDir } from '../../loop-agent/v3/agent-yaml.js';
import { installedOrganPacks, packTemplatesDir, templateDirIn } from '../../kit/elan-organ/organ-packs.js';
import type { ArtifactEnvelope } from '../../kit/elan-organ/artifact.js';
import type { ElanRequest } from '../../loop-agent/v5/elan-life.js';
import type { ResolvedGraphUnit } from '../../self-implement/graph-unit-resolver.js';
import type { InProcessHandler, InProcessHandlerContext } from '../in-process-registry.js';
import { loadUnitFrame, materializeFrameUnit } from './unit-frame.js';

export const ELAN_CALL_PREFIX = 'elan:';
const REPO = join(import.meta.dir, '..', '..', '..');
const FRAME_PATH = join(REPO, 'graphs', 'loop-agents', '_shared', 'elan-unit-frame.yaml');
const TEMPLATES = join(REPO, 'graphs', 'loop-agents', '_templates');

export type ResolvedElanUnit = ResolvedGraphUnit & { readonly elan: { readonly id: string; readonly call: string; readonly dir: string } };

export const isElanCall = (call: string | undefined): boolean => typeof call === 'string' && call.startsWith(ELAN_CALL_PREFIX);

export function parseElanCall(call: string): { id: string; major: number } | null {
  const m = /^elan:([a-z][a-z0-9-]*)@\^?(\d+)$/u.exec(call);
  return m ? { id: m[1]!, major: Number(m[2]) } : null;
}

/** Where a task template lives: `elans/<id>/agent.yaml` beside the calling weave first, then the shipped and installed templates. */
export function findElanTemplate(id: string, callerPath: string): string | null {
  const local = join(dirname(callerPath), 'elans', id);
  if (existsSync(join(local, 'agent.yaml'))) return local;
  return templateDirIn([TEMPLATES, ...installedOrganPacks().map(p => packTemplatesDir(p.pkg))], id);
}

/** The task Elan as a weave unit, or a load-time refusal (not found · does not lint · not `mode: task` · wrong major). */
export function resolveElanUnit(call: string, callerPath: string): ResolvedElanUnit {
  const frame = loadUnitFrame(FRAME_PATH);
  const parsed = parseElanCall(call);
  if (!parsed) throw new Error(`elan unit refused: ${call} — expected elan:<template>@^${frame.boundaryMajor}`);
  if (parsed.major !== frame.boundaryMajor) throw new Error(`elan unit refused: ${call} — the Elan cell contract is @${frame.boundaryMajor}`);
  const dir = findElanTemplate(parsed.id, callerPath);
  if (!dir) throw new Error(`elan unit refused: ${call} — no task template «${parsed.id}» (elans/<id>/agent.yaml beside the weave · ${TEMPLATES} · installed packs)`);
  const lint = lintAgentDir(dir, { triggersDir: join(REPO, 'graphs', 'triggers') });
  if (!lint.ok || !lint.compiled) throw new Error(`elan unit refused: ${call} — agent.yaml does not lint: ${lint.errors.join(' · ')}`);
  if (lint.compiled.mode !== 'task') throw new Error(`elan unit refused: ${call} — a weave cell is a task Elan (mode: task); «${parsed.id}» is resident`);
  const salt = readFileSync(join(dir, 'agent.yaml'), 'utf8');
  const unit = materializeFrameUnit(frame, parsed.id, { elan: parsed.id, elan_dir: dir }, salt, join(dir, 'agent.yaml'), 'elan', call);
  return { ...unit, elan: { id: parsed.id, call, dir } };
}

// ── the handler ─────────────────────────────────────────────────────────────────────────────────────────────────────

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** What a started Elan ends with — the template door's handle, narrowed to what the cell needs. */
export interface ElanCellEnd { readonly verdict: 'done' | 'failed'; readonly reason: string; readonly artifacts: readonly ArtifactEnvelope[] }
/** `dir` = the template dir the resolver linted — the start must open exactly that one. */
export type ElanCellStart = (template: string, req: ElanRequest, ctx: InProcessHandlerContext, dir: string) =>
  Promise<{ readonly id: string; readonly done: Promise<ElanCellEnd> } | { readonly refused: string }>;

/** The live start: the template door (elan-cli.ts openTemplateElan · startElan) opened on exactly the dir the resolver linted
 *  (a weave-local `elans/<id>` included) ⊕ the run's artifact envelopes. */
export const liveElanStart = (open?: typeof import('../../loop-agent/v5/elan-cli.js').openTemplateElan): ElanCellStart => async (template, req, _ctx, dir) => {
  const openTemplateElan = open ?? (await import('../../loop-agent/v5/elan-cli.js')).openTemplateElan;
  const { runArtifacts } = await import('../../kit/elan-organ/live-wiring.js');
  const opened = await openTemplateElan(template, req, { dir });
  if ('refused' in opened) return { refused: opened.refused };
  const h = opened.handle;
  const done = h.done.then(r => ({ verdict: r.verdict, reason: r.reason, artifacts: runArtifacts(r.workdir?.runDir) }))
    .finally(() => opened.close());
  return { id: h.id, done };
};

/** The cell's goal: the weave node's `with: { goal }` (carried as context.graphNode.goal) — else the run's ask. */
export function elanCellGoal(input: unknown): string | null {
  const ctx = isMap(input) && isMap(input.context) ? input.context : {};
  const node = isMap(ctx.graphNode) ? ctx.graphNode : {};
  const goal = typeof node.goal === 'string' && node.goal.trim() ? node.goal : isMap(input) && typeof input.ask === 'string' ? input.ask : '';
  return goal.trim() ? goal.trim() : null;
}

/** `handler:elan-unit` — start one task Elan, wait for its end; outcome done | failed (death · refusal · failed verdict). */
export function createElanUnitHandler(opts: { readonly start?: ElanCellStart } = {}): InProcessHandler {
  const start = opts.start ?? liveElanStart();
  return async (ctx) => {
    const nodeInput = isMap(ctx.nodeInput) ? ctx.nodeInput : {};
    const template = typeof nodeInput.elan === 'string' ? nodeInput.elan : '';
    const dir = typeof nodeInput.elan_dir === 'string' ? nodeInput.elan_dir : '';
    const failed = (reason: string, elan: string | null = null) =>
      ({ ok: true, outcome: 'failed', result: { envelopes: [] }, evidence: { template, elanRun: elan ? `elan:${template}#${elan}` : null, reason } });
    if (!template || !dir) return failed('no template on the cell node');
    const goal = elanCellGoal(ctx.input);
    if (!goal) return failed('no goal — the weave node names none (with: { goal }) and the run has no ask');
    const req: ElanRequest = { goal, owner: `weave:${ctx.graphId}`, parent: `weave:${ctx.graphId}#${ctx.runId}/${ctx.nodeId}`, hints: [] };
    let opened: Awaited<ReturnType<ElanCellStart>>;
    try { opened = await start(template, req, ctx, dir); }
    catch (error) { return failed(`the template door threw: ${error instanceof Error ? error.message : String(error)}`); }
    if ('refused' in opened) return failed(`refused: ${opened.refused}`);
    let end: ElanCellEnd;
    try { end = await opened.done; }
    catch (error) { return failed(`the Elan died: ${error instanceof Error ? error.message : String(error)}`, opened.id); }
    const evidence = { template, elanRun: `elan:${template}#${opened.id}`, reason: end.reason, verdict: end.verdict, envelopes: end.artifacts.length };
    return end.verdict === 'done'
      ? { ok: true, outcome: 'done', result: { envelopes: end.artifacts }, evidence }
      : { ok: true, outcome: 'failed', result: { envelopes: end.artifacts }, evidence };
  };
}

export const elanUnitHandler: InProcessHandler = createElanUnitHandler();
