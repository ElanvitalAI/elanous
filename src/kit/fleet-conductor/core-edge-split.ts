// FLEET-GOAL-SPLIT-CORE-EDGE (0.4.13 P0 · 대표 12-13 07:5x «골 자체가 크면 쪼개기 · 코어와 엣지 분리 했나요»)
//
// A big contract goal starts as ONE core goal; its edges are separate, smaller work. «Big» and every bound live in
// graphs/policies/goal-size.yaml (core_edge_split) — no number here.
//
// 세 얼굴: 관측 = the conductor event `core-edge-split` (goal · reasons · edge cells · kept · dropped) ⊕ the edge cells on the board /
// 판단 근거 = goal-size.yaml core_edge_split ⊕ the cell's own goal-contract@1 / 수복과 인계 = an edge cell the door refuses stays in the
// core goal (nothing is lost) · the edge cells are P2 and wait for a hand (the conductor auto-goals P0/P1 only).
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { contractTokens } from '../../land-graph/review-finding-triage.js';
import { parse as parseYaml } from 'yaml';
import { contractFromDocument, type GoalContract } from '../goal-contract/index.js';

export interface CoreEdgeSplitPolicy {
  readonly kinds: readonly string[];
  readonly coreOver: number;
  readonly filesOver: number;
  readonly edgesOver: number;
  readonly coreKeepsEdges: number;
  readonly userPath: RegExp;
  readonly edgePriority: string;
  readonly edgeCellsMax: number;
  readonly edgeIdInfix: string;
  readonly addArgv: readonly string[];
  readonly addEnv: Readonly<Record<string, string>>;
  readonly addTimeoutSec: number;
  readonly existsMarker: string;
}

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const goalSizePolicyPath = (repo: string = REPO): string => join(repo, 'graphs', 'policies', 'goal-size.yaml');

const rec = (v: unknown, at: string): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`goal-size: ${at} must be a map`);
  return v as Record<string, unknown>;
};
const int = (v: unknown, at: string): number => {
  if (!Number.isSafeInteger(v) || (v as number) < 0) throw new Error(`goal-size: ${at} must be a non-negative integer`);
  return v as number;
};
const str = (v: unknown, at: string): string => {
  if (typeof v !== 'string' || !v.trim()) throw new Error(`goal-size: ${at} must be a non-empty string`);
  return v;
};
const strs = (v: unknown, at: string): string[] => {
  if (!Array.isArray(v) || !v.length || v.some(x => typeof x !== 'string' || !x.trim())) throw new Error(`goal-size: ${at} must be a non-empty string list`);
  return v as string[];
};

export function parseGoalSizePolicy(text: string): CoreEdgeSplitPolicy {
  const raw = rec(parseYaml(text), 'root');
  if (raw.schema !== 1) throw new Error('goal-size: schema must be 1');
  const s = rec(raw.core_edge_split, 'core_edge_split');
  const env = rec(s.add_env ?? {}, 'core_edge_split.add_env');
  return {
    kinds: strs(s.kinds, 'core_edge_split.kinds'),
    coreOver: int(s.core_over, 'core_edge_split.core_over'),
    filesOver: int(s.files_over, 'core_edge_split.files_over'),
    edgesOver: int(s.edges_over, 'core_edge_split.edges_over'),
    coreKeepsEdges: Math.max(1, int(s.core_keeps_edges, 'core_edge_split.core_keeps_edges')),
    userPath: new RegExp(str(s.user_path, 'core_edge_split.user_path'), 'i'),
    edgePriority: str(s.edge_priority, 'core_edge_split.edge_priority'),
    edgeCellsMax: int(s.edge_cells_max, 'core_edge_split.edge_cells_max'),
    edgeIdInfix: str(s.edge_id_infix, 'core_edge_split.edge_id_infix'),
    addArgv: strs(s.add_argv, 'core_edge_split.add_argv'),
    addEnv: Object.fromEntries(Object.entries(env).map(([k, v]) => [k, str(v, `core_edge_split.add_env.${k}`)])),
    addTimeoutSec: int(s.add_timeout_sec, 'core_edge_split.add_timeout_sec'),
    existsMarker: str(s.exists_marker, 'core_edge_split.exists_marker'),
  };
}

export function loadGoalSizePolicy(path: string = goalSizePolicyPath()): CoreEdgeSplitPolicy {
  return parseGoalSizePolicy(readFileSync(path, 'utf8'));
}

type Edge = GoalContract['edges'][number];

/** One edge cell the split asks the cell door for. */
export interface EdgeCell {
  readonly id: string;
  readonly version: string;
  readonly priority: string;
  readonly title: string;
  readonly done: string;
  readonly source: string;
  readonly edge: string;
  /** `decision` = a question for a person: no body is sent for it, and it has no contract for a judge. Absent = code. */
  readonly kind?: 'decision';
  readonly contract: GoalContract;
  readonly body?: string;
  readonly predecessors?: readonly string[];
  /** The machine that made the cell. */
  readonly maker: string;
}

export interface SplitInput {
  readonly id: string;
  readonly version: string;
  readonly kind: string;
  readonly title: string;
  readonly done: string;
  readonly files?: readonly string[];
  readonly contract?: GoalContract;
}

export type SplitPlan =
  | { readonly split: false }
  | { readonly split: true; readonly reasons: readonly string[]; readonly keep: readonly Edge[]; readonly cells: readonly EdgeCell[]; readonly drop: readonly Edge[] };

// any repo-relative path with a directory and an extension (no directory allow-list — terra r2: config/*.yaml went uncounted) · a URL
// never matches (its path follows «//», not a blank or quote)
const PATH = /(?:^|[\s`'"(\[])((?:\.?[\w-]+\/)+[\w@.\-]+\.[a-z]{1,5})(?=$|[\s`'",)\]:;·]|\.(?:\s|$))/gm;

/** Target files: the goal's pinned `files`, else the repo paths its title ⊕ done-when name. */
export function targetFiles(g: Pick<SplitInput, 'files' | 'title' | 'done'>): string[] {
  const pinned = (g.files ?? []).filter(f => typeof f === 'string' && f.trim());
  if (pinned.length) return [...new Set(pinned)];
  return [...new Set([...`${g.title}\n${g.done}`.matchAll(PATH)].map(m => m[1]!.replace(/[.]+$/, '')))];
}

/** The split plan for one goal — `{ split: false }` for a goal that is not big (or not of a split kind, or contractless). */
export function planCoreEdgeSplit(g: SplitInput, p: CoreEdgeSplitPolicy): SplitPlan {
  const c = g.contract;
  if (!c || !p.kinds.includes(g.kind)) return { split: false };
  const core = c.core.filter(r => r.id !== 'C0').length;
  const files = targetFiles(g).length;
  const edges = c.edges.length;
  const reasons = [
    core > p.coreOver ? `core ${core} > ${p.coreOver}` : '',
    files > p.filesOver ? `files ${files} > ${p.filesOver}` : '',
    edges > p.edgesOver ? `edges ${edges} > ${p.edgesOver}` : '',
  ].filter(Boolean);
  if (!reasons.length) return { split: false };
  const keep = c.edges.slice(0, p.coreKeepsEdges);
  const rest = c.edges.slice(p.coreKeepsEdges);
  const user = rest.filter(e => p.userPath.test(e.case));
  const asCells = user.slice(0, p.edgeCellsMax);
  // user-path edges past the cap are dropped like the internal ones: the cap bounds the cells of one goal across every rewrite
  // (keeping them in the core goal would let the next rewrite turn them into cells again — terra r1)
  const drop = [...rest.filter(e => !p.userPath.test(e.case)), ...user.slice(p.edgeCellsMax)];
  const cells = asCells.map(e => edgeCell(g, c, e, p));
  // an already split core goal (written again on a re-route) has nothing left to move — it is not split again
  if (!cells.length && !drop.length) return { split: false };
  return { split: true, reasons, keep, cells, drop };
}

function edgeCell(g: SplitInput, parent: GoalContract, e: Edge, p: CoreEdgeSplitPolicy): EdgeCell {
  const id = `${g.id}${p.edgeIdInfix}${e.id}`;
  const device = parent.sim?.device ?? 'supervisors';
  const scene = { kind: 'sim' as const, ref: `${device}/${id}`, status: 'new' as const };
  const contract: GoalContract = {
    contract: 'goal-contract@1',
    goal: id,
    sim: { device, status: 'exists' },
    core: [{ id: 'C1', claim: e.case, security4: 'none', proof: e.proof.kind === 'test' ? e.proof : scene }],
    edges: [{ id: 'E1', case: `${g.id}'s landed core behaviour stays as it is`, expect: 'pinned', proof: scene }],
    universe: [{ id: 'U1', universe: 'test', event: `a synthetic input for edge ${e.id} of ${g.id} at the real entry point`, proof: scene }],
  };
  return {
    id, version: g.version, priority: p.edgePriority,
    title: `[edge] ${g.id} ${e.id} — ${e.case}`.slice(0, 200),
    done: `${e.case} (expect ${e.expect}) · core = ${g.id}`,
    source: `FLEET-GOAL-SPLIT-CORE-EDGE · edge ${e.id} of ${g.id}`,
    edge: e.id, maker: 'fleet-edge', contract,
  };
}

/** The core goal's contract: every core row ⊕ universe ⊕ the kept edges ⊕ every edge whose cell the door did not take. */
export function coreContract(parent: GoalContract, plan: Extract<SplitPlan, { split: true }>, registered: ReadonlySet<string>): GoalContract {
  const unregistered = plan.cells.filter(c => !registered.has(c.id)).map(c => c.edge);
  const keepIds = new Set([...plan.keep.map(e => e.id), ...unregistered]);
  return { ...parent, edges: parent.edges.filter(e => keepIds.has(e.id)) };
}

/** What a person types to look at a card without a contract; it is written into the cell and nothing here starts it. */
function lookAtCard(id: string): string {
  return `eln release checklist history ${id}`;
}

/** The live cell door for one edge cell (`eln release checklist add … --contract <file>`): added · already on the board · refused. */
export function liveCellAdd(cell: EdgeCell, p: CoreEdgeSplitPolicy, deps: {
  readonly spawn: (bin: string, args: readonly string[], opts: { env: NodeJS.ProcessEnv; timeoutMs: number }) => { status: number | null; out: string };
  readonly writeTemp: (name: string, text: string) => string;
  /** What the door said when it took nothing. Without it the record has only the id, and nobody can tell why. */
  readonly refused?: (said: string, answered: boolean) => void;
}): 'added' | 'exists' | false {
  const file = cell.kind === 'decision' ? null : deps.writeTemp(`${cell.id}.contract.json`, JSON.stringify(cell.contract));
  const [bin, ...args] = p.addArgv;
  const r = deps.spawn(bin!, [...args, cell.id, cell.title,
    // A goal of `eln harness ask` stands on no board (its version is `ask`): its pieces go to the board the door calls current.
    ...(/^(?:\d+\.\d+\.\d+|archive-)/.test(cell.version) ? ['--version', cell.version] : []), '--made-by', cell.maker, '--priority', cell.priority, '--kind', cell.kind ?? 'code',
    ...(file ? ['--contract', file] : ['--proof-universe', 'test', '--proof-command', lookAtCard(cell.id)]), '--done', cell.done, '--source', cell.source,
    ...(cell.body ? ['--body', cell.body] : []), ...(cell.predecessors?.length ? ['--predecessor', ...cell.predecessors] : [])], { env: { ...process.env, ...p.addEnv }, timeoutMs: p.addTimeoutSec * 1000 });
  if (r.status === 0) return 'added';
  if (r.out.includes(p.existsMarker)) return 'exists';
  const said = r.out.trim().split('\n').filter(l => !l.startsWith('⚠')).join(' ').slice(-400);
  // Only the door's own refusal (❌) is an answer: a crash or a lost connection is asked again.
  deps.refused?.(said || `no answer (exit ${r.status ?? 'none'})`, r.status !== null && /^❌/m.test(r.out));
  return false;
}

// Review split: a MUST is already a defect assertion. Match its evidence against
// the new side of the reviewed patch, never against a whole touched file.
export function reviewSplitRules(diff: string, headerPath: (line: string) => string | null, body = '') {
  const policy = rec(parseYaml(readFileSync(join(REPO, 'graphs', 'policies', 'review-core-edge.yaml'), 'utf8')), 'review');
  const split = rec(policy.split, 'split');
  const rule = (key: string) => new RegExp(str(split[key], key), 'i');
  const core = rule('core_claim'), missing = rule('missing_proof'), changed = rule('changed');
  const style = rule('style'), speculative = rule('speculative'), untouched = rule('untouched'), request = rule('evidence_request');
  const min = int(split.token_min, 'token_min'), overlap = int(split.claim_overlap, 'claim_overlap');
  const contract = contractFromDocument(body);
  const claims = 'value' in contract ? contract.value.core.map(c => contractTokens(c.claim, min)) : [];
  const additions = new Map<string, Set<number>>();
  const symbols = new Set<string>();
  let path: string | null = null;
  let next: number | undefined;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      path = headerPath(line);
      next = undefined;
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk && path) {
      next = Number(hunk[1]);
      if (!additions.has(path)) additions.set(path, new Set());
    } else if (path && next !== undefined && line.startsWith('+')) {
      additions.get(path)!.add(next++);
      for (const m of line.matchAll(/\b([\w$]+)\s*\(/g)) symbols.add(m[1]!);
    } else if (next !== undefined && line.startsWith(' ')) next++;
  }

  return (text: string): { kind: 'core' | 'edge'; rule: string } | undefined => {
    if (missing.test(text)) {
      const words = contractTokens(text, min);
      if (core.test(text) || claims.some(c => [...c].filter(w => words.has(w)).length >= overlap))
        return { kind: 'core', rule: 'missing-core-proof' };
    }
    if (style.test(text)) return { kind: 'edge', rule: 'style' };
    if (speculative.test(text)) return { kind: 'edge', rule: 'speculative' };
    if (untouched.test(text)) return { kind: 'edge', rule: 'untouched' };
    if (request.test(text)) return undefined;
    const refs = [...text.matchAll(/([\w@./-]+\.[\w-]+)(?::|#L)(\d+)(?:-(?:L)?(\d+))?/g)];
    if (refs.length && additions.size) {
      for (const [, file, start, end] of refs) {
        const paths = [...additions.keys()].filter(p => p === file || p.endsWith('/' + file));
        for (const p of paths) for (const n of additions.get(p)!) {
          if (n >= Number(start) && n <= Number(end ?? start)) return { kind: 'core', rule: 'changed-line' };
        }
      }
      return { kind: 'edge', rule: 'untouched-line' };
    }
    if (changed.test(text) || text.split(/[^\w$]+/).some(word => word.length >= min && symbols.has(word)))
      return { kind: 'core', rule: 'changed-code' };
    return undefined;
  };
}
