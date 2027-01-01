// Union weave unit resolver: `union:<way>@^1` resolves known Union topology ways into a component unit
// using `graphs/unions/templates/weave/union-unit-frame.yaml` and refuses unknown ways or unsupported majors.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { documentFor, type QuestionPlan } from '../../kit/union-spec/from-question.js';
import { parseUnionSpec } from '../../kit/union-spec/schema.js';
import { startShippedUnion } from '../../kit/union-spec/weave.js';
import { checkByReading } from '../../kit/union-spec/check-by-reading.js';
import { loadBodyPickPolicy } from '../../worker/body-picker.js';
import { rightsOf, runLocalMember, type MemberRights } from '../../worker/local-member.js';
import type { SubagentEnvelope, ChildResult } from '../../worker/subagent-scale-out.js';
import { readGraphFile } from '../../graph-v2/graph-document.js';
import type { ResolvedGraphUnit } from '../../self-implement/graph-unit-resolver.js';
import type { InProcessHandler } from '../in-process-registry.js';
import { materializeFrameUnit, type UnitFrame } from './unit-frame.js';

export const UNION_CALL_PREFIX = 'union:';
const REPO = join(import.meta.dir, '..', '..', '..');
const FRAME_PATH = join(REPO, 'graphs', 'unions', 'templates', 'weave', 'union-unit-frame.yaml');
const SCHEMA_PATH = join(REPO, 'graphs', '_schema', 'union.v1.json');
const GRAPH_ID_PREFIX = 'union-unit-';

export type ResolvedUnionUnit = ResolvedGraphUnit & {
  readonly union: { readonly way: string; readonly call: string };
};

let cachedKnownWays: ReadonlySet<string> | null = null;
let cachedSchemaText: string | null = null;

function loadKnownWays(): { readonly ways: ReadonlySet<string>; readonly schemaText: string } {
  if (cachedKnownWays && cachedSchemaText !== null) {
    return { ways: cachedKnownWays, schemaText: cachedSchemaText };
  }
  const schemaText = readFileSync(SCHEMA_PATH, 'utf8');
  const parsed = JSON.parse(schemaText) as {
    $defs?: { topology?: { oneOf?: Array<{ properties?: { pattern?: { const?: string } } }> } };
  };
  const ways = new Set(
    (parsed.$defs?.topology?.oneOf ?? [])
      .map(shape => shape.properties?.pattern?.const)
      .filter((name): name is string => typeof name === 'string' && name.length > 0),
  );
  cachedKnownWays = ways;
  cachedSchemaText = schemaText;
  return { ways, schemaText };
}

export const isUnionCall = (call: string | undefined): boolean =>
  typeof call === 'string' && call.startsWith(UNION_CALL_PREFIX);

export function parseUnionCall(call: string): { way: string; major: number } | null {
  const m = /^union:([a-z][a-z0-9-]*)@\^?(\d+)$/u.exec(call);
  return m ? { way: m[1]!, major: Number(m[2]) } : null;
}

let cachedFrame: UnitFrame | null = null;
const FRAME_KEYS = ['version', 'entry_node', 'terminal_nodes', 'unit', 'nodes', 'edges'] as const;

function loadUnionUnitFrame(): UnitFrame {
  if (cachedFrame) return cachedFrame;
  const raw = readGraphFile(FRAME_PATH) as Record<string, unknown>;
  const majorMatch = /^(\d+)/.exec(String(raw.version ?? ''));
  const boundaryMajor = majorMatch ? Number(majorMatch[1]) : NaN;
  if (!Number.isSafeInteger(boundaryMajor)) {
    throw new Error(`unit frame invalid: ${FRAME_PATH} (version)`);
  }
  const graph = Object.fromEntries(Object.entries(raw).filter(([k]) => (FRAME_KEYS as readonly string[]).includes(k)));
  cachedFrame = { boundaryMajor, graphIdPrefix: GRAPH_ID_PREFIX, numbers: {}, graph };
  return cachedFrame;
}

/** Resolve a shipped Union way call (`union:<way>@^1`) or refuse unknown ways / unsupported versions. */
export function resolveUnionUnit(call: string, _callerPath?: string): ResolvedUnionUnit {
  const frame = loadUnionUnitFrame();
  const parsed = parseUnionCall(call);
  const { ways, schemaText } = loadKnownWays();
  if (!parsed || parsed.major !== frame.boundaryMajor || !ways.has(parsed.way)) {
    throw new Error(`union unit refused: ${call} — expected a known way at @^${frame.boundaryMajor}`);
  }
  const unit = materializeFrameUnit(frame, parsed.way, { way: parsed.way }, schemaText, FRAME_PATH, 'union', call);
  return { ...unit, union: { way: parsed.way, call } };
}

const map = (x: unknown): Record<string, any> => x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, any> : {};
export type UnionMember = (task: SubagentEnvelope, rights: MemberRights, signal?: AbortSignal) => Promise<ChildResult>;
export function createUnionUnitHandler(member: UnionMember = runLocalMember): InProcessHandler {
  return async ctx => {
    const way = map(ctx.nodeInput).way;
    const input = map(ctx.input), node = map(map(input.context).graphNode);
    const failed = (reason: string) => ({ ok: true as const, outcome: 'failed', result: null, evidence: { reason } });
    try {
      const question = typeof node.question === 'string' ? node.question : input.ask;
      const spec = parseUnionSpec(documentFor({ ...node, sides: node.sides ?? node.parts, stages: node.stages ?? node.parts, checks: node.checks ?? node.parts, way, question } as QuestionPlan));
      if (Array.isArray(spec)) return failed(spec.map(x => `${x.path}: ${x.message}`).join('; '));
      const rights = rightsOf(ctx.ourRun);
      const topology = spec.spec.topology;
      const check = topology.pattern === 'generator-verifier'
        ? checkByReading(spec.spec.goal, topology.verify.checks, spec.spec.bodies[topology.verify.body]!, ({ task }, signal) => member(task, rights, signal), question)
        : undefined;
      const state = await startShippedUnion(spec, ctx.stateRoot!, {
        manifest: () => [], policy: loadBodyPickPolicy(), ledger: () => [], now: Date.now,
        picked() {}, async release() {},
        async launch(_pick, task, signal) { return member(task, rights, signal); },
        async launchPool(_pool, task, signal) { return member(task, rights, signal); },
      }, { signal: ctx.signal, check });
      const record = state.nodes.find(n => n.nodeId === state.path[0]);
      const value = typeof record?.output === 'string' ? JSON.parse(record.output) : map(record?.output);
      const final = value?.evidence?.final;
      if (!final || typeof final.answer !== 'string') return failed(`Union returned no answer: ${state.status} ${record?.error ?? ''}`);
      const outcome = value.outcome === 'done' ? (final.open?.length ? 'open' : 'done') : 'failed';
      return { ok: true, outcome, result: final, evidence: { pattern: way, status: value.outcome } };
    } catch (error) { return failed(error instanceof Error ? error.message : String(error)); }
  };
}
export const unionUnitHandler = createUnionUnitHandler();
