import { contractFromGoal, type GoalContract } from '../kit/goal-contract/index.js';
import { SIM_WORLD_IDS } from '../ux-sim/sim-world/types.js';
import { cellPart, countDoneWhenClauses, type DecomposeGoal, type SizeVerdict } from './fleet-decompose-intake.js';
import type { FleetDecomposePolicy } from './fleet-decompose-policy.js';

// ---------- scout (repo grounding for the brain) ----------

/** Words of the cell text worth matching against paths (lowercase · ASCII · plural «s» dropped · stop words out). */
export function cellWords(text: string, policy: Pick<FleetDecomposePolicy, 'scout'>): string[] {
  const stop = new Set(policy.scout.stopWords.map((w) => w.toLowerCase()));
  const words = new Set<string>();
  for (const m of text.toLowerCase().matchAll(/[a-z][a-z0-9]+/g)) {
    for (const part of m[0].split(/(?<=[a-z])(?=[0-9])/)) {
      const w = part.length > policy.scout.minWordLen && part.endsWith('s') ? part.slice(0, -1) : part;
      if (w.length >= policy.scout.minWordLen && !stop.has(w) && !stop.has(part)) words.add(w);
    }
  }
  return [...words];
}

/** Repo files whose path shares the most words with the cell (ties: shorter path) — the brain's file menu. */
export function scoutCandidates(cellText: string, files: readonly string[], policy: Pick<FleetDecomposePolicy, 'scout'>): string[] {
  const words = cellWords(cellText, policy);
  if (words.length === 0) return [];
  const scored = files.flatMap((f) => {
    const segs = f.toLowerCase().split(/[/._-]+/);
    const hits = words.filter((w) => segs.some((s) => s === w || s.startsWith(w))).length;
    return hits > 0 ? [{ f, hits }] : [];
  });
  return scored.sort((a, b) => b.hits - a.hits || a.f.length - b.f.length || a.f.localeCompare(b.f)).slice(0, policy.scout.maxFiles).map((x) => x.f);
}

// ---------- the plan ----------

export interface SubCell {
  readonly id: string;
  readonly title: string;
  readonly files: readonly string[];
  readonly doneWhen: string;
  readonly dependsOn: readonly string[];
  /** One SimKit line: `eln sim new <world>/<SCENE-ID> --cell <id> --title "…"`. */
  readonly sim: string;
  readonly coreId?: string;
  readonly edgeIds?: readonly string[];
}

export interface DecomposePlan { readonly subcells: readonly SubCell[] }

const asStrings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim()) : []);

/** The LLM answer → a plan. Accepts a bare JSON object or one fenced block; snake_case or camelCase keys. */
export function parsePlanText(text: string): DecomposePlan | { error: string } {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const body = (fenced ? fenced[1]! : text).trim();
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) return { error: 'plan: no JSON object in the answer' };
  let raw: unknown;
  try { raw = JSON.parse(body.slice(start, end + 1)); } catch (e) { return { error: `plan: invalid JSON (${e instanceof Error ? e.message : String(e)})` }; }
  const list = (raw as { subcells?: unknown; sub_cells?: unknown }).subcells ?? (raw as { sub_cells?: unknown }).sub_cells;
  if (!Array.isArray(list)) return { error: 'plan: «subcells» list missing' };
  const subcells = list.map((x): SubCell => {
    const o = (x ?? {}) as Record<string, unknown>;
    return {
      id: typeof o.id === 'string' ? o.id.trim() : '',
      title: typeof o.title === 'string' ? o.title.trim() : '',
      files: asStrings(o.files),
      doneWhen: typeof o.done_when === 'string' ? o.done_when.trim() : typeof o.doneWhen === 'string' ? o.doneWhen.trim() : '',
      dependsOn: asStrings(o.depends_on ?? o.dependsOn),
      ...(typeof o.core_id === 'string' ? { coreId: o.core_id } : {}),
      ...(Array.isArray(o.edge_ids) ? { edgeIds: asStrings(o.edge_ids) } : {}),
      sim: typeof o.sim === 'string' ? o.sim.trim() : '',
    };
  });
  return { subcells };
}

/** Topological order (Kahn · ties keep plan order) · null = a cycle. */
export function topoOrder(subs: readonly SubCell[]): string[] | null {
  const ids = subs.map((s) => s.id);
  const indeg = new Map(ids.map((id) => [id, 0]));
  for (const s of subs) for (const d of s.dependsOn) if (indeg.has(d)) indeg.set(s.id, (indeg.get(s.id) ?? 0) + 1);
  const out: string[] = [];
  const ready = ids.filter((id) => indeg.get(id) === 0);
  while (ready.length) {
    ready.sort((a, b) => ids.indexOf(a) - ids.indexOf(b));
    const id = ready.shift()!;
    out.push(id);
    for (const s of subs) {
      if (!s.dependsOn.includes(id)) continue;
      const n = (indeg.get(s.id) ?? 0) - 1;
      indeg.set(s.id, n);
      if (n === 0) ready.push(s.id);
    }
  }
  return out.length === ids.length ? out : null;
}

/** a reaches b through depends_on (b depends on … a). */
function ordered(subs: readonly SubCell[], a: string, b: string): boolean {
  const by = new Map(subs.map((s) => [s.id, s]));
  const seen = new Set<string>();
  const stack = [b];
  while (stack.length) {
    const cur = stack.pop()!;
    for (const d of by.get(cur)?.dependsOn ?? []) {
      if (d === a) return true;
      if (!seen.has(d)) { seen.add(d); stack.push(d); }
    }
  }
  return false;
}

/** The scene a piece names for itself in its sim line: written by the piece, so its status is new. */
export function subcellScene(sub: Pick<SubCell, 'sim'>): { kind: 'sim'; ref: string; status: 'new' } | undefined {
  const m = /^eln sim new ([\w-]+)\/([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*)\b/.exec(sub.sim);
  return m && SIM_WORLD_IDS.some(id => id === m[1]) ? { kind: 'sim', ref: `${m[1]}/${m[2]}`, status: 'new' } : undefined;
}

/** A sub-cell's slice of the parent contract. When the parent has edges the sub-cell must name its edge_ids explicitly — an omitted
 *  list is not «no edge applies» (#43790 review) and a code sub-cell carries at least one parent edge (#43818 review r3). */
export function subcellContract(parent: GoalContract, sub: SubCell): GoalContract | undefined {
  const proof = subcellScene(sub);
  const core = parent.core.find(row => row.id === sub.coreId);
  // every code sub-cell carries ≥1 parent edge when the parent has edges (the code-cell door refuses an edge-less contract)
  if (parent.edges.length && !sub.edgeIds?.length) return undefined;
  const edgeIds = sub.edgeIds ?? [];
  const edges = parent.edges.filter(row => edgeIds.includes(row.id));
  if (!proof || !core || edges.length !== edgeIds.length) return undefined;
  // The cell door refuses a row that three cells share (copied-rows.ts), so a row handed down says which piece it is about.
  // It claims what it builds and nothing of the rest, and proves it with its own scene: one scene of the parent would turn every piece green.
  const { universe: _whole, ...rest } = parent;
  return { ...rest, sim: { device: proof.ref.slice(0, proof.ref.indexOf('/')), status: 'exists' }, core: [{ ...core, claim: sub.doneWhen, proof }],
    edges: edges.map(row => ({ ...row, case: `${row.case} — in the piece ${sub.id} «${sub.title}»: ${sub.doneWhen}`, proof })),
    universe: [{ id: 'U1', universe: 'test', event: `Run ${proof.ref} at the entry point of ${sub.id}: ${sub.doneWhen}`, proof }],
    // A parent that says why it has no edge hands that down; a second reason beside it is refused, and no piece of such a goal was ever written (12-29, 12-30).
    ...(!edges.length && !parent.fault_without_edge ? { edges_none_reason: 'The parent contract has no edge rows' } : {}) };
}

/** A sub-cell of a parent with no goal-contract@1 (a legacy cell): the contract is its own done-when ⊕ the planned scene its sim line
 *  names (status new — written by the sub-cell). Every sub-cell is a code cell, and the cell and launch doors require a complete
 *  contract, so a legacy parent's split keeps working instead of failing at register (#43818 review). undefined = no usable sim line. */
export function legacySubcellContract(sub: SubCell): GoalContract | undefined {
  const scene = subcellScene(sub);
  if (!scene || !sub.doneWhen) return undefined;
  return {
    contract: 'goal-contract@1',
    core: [{ id: 'C1', claim: sub.doneWhen, security4: 'none', proof: scene }],
    sim: { device: scene.ref.slice(0, scene.ref.indexOf('/')), status: 'exists' },
    edges: [{ id: 'E1', case: `${sub.title}: the input boundary the sub-cell scene pins`, expect: 'pinned', proof: scene }],
    universe: [{ id: 'U1', universe: 'test', event: `Run ${scene.ref} at the sub-cell entry point`, proof: scene }],
  };
}

/** The sub-cell contract to register and launch: the parent's slice when the parent has a contract, the legacy promotion when it has none. */
export function subcellContractFor(parent: { goal: string; contract?: unknown }, sub: SubCell): GoalContract | undefined {
  const source = contractFromGoal(parent);
  if ('value' in source) return subcellContract(source.value, sub);
  return 'missing' in source && source.missing ? legacySubcellContract(sub) : undefined;
}

export interface PlanVerdict { readonly ok: boolean; readonly reasons: readonly string[]; readonly order: readonly string[] }

/** Reject: bad ids · too few / too many sub-cells · a sub-cell with no file or more than max files · more than one done-when ·
 *  no sim line · unknown depends_on · a cycle · two sub-cells writing one file with no order between them · identical file sets. */
export function verifyPlan(plan: DecomposePlan, policy: FleetDecomposePolicy,
  pathState: (path: string) => 'file' | 'dir' | 'missing' = () => 'file', declared: readonly string[] = [], contract?: GoalContract): PlanVerdict {
  // FLEET-BATCH-NO-REFUSE: the goal's own listed files (and their directories) may be new — never «does not exist»
  const dirOf = (f: string): string => (f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '.');
  const declaredDirs = new Set(declared.map(dirOf));
  const p = policy.plan;
  const subs = plan.subcells;
  const reasons: string[] = [];
  const ids = subs.map((s) => s.id);
  if (subs.length < p.minSubcells) reasons.push(`too few sub-cells: ${subs.length} < ${p.minSubcells} (a split into one is no split)`);
  if (subs.length > p.maxSubcells) reasons.push(`too fine: ${subs.length} sub-cells > ${p.maxSubcells}`);
  if (ids.some((id) => !/^[A-Z0-9][A-Z0-9-]*$/.test(id))) reasons.push(`sub-cell ids must be UPPER-KEBAB: ${ids.filter((id) => !/^[A-Z0-9][A-Z0-9-]*$/.test(id)).join(', ') || '(empty)'}`);
  if (new Set(ids).size !== ids.length) reasons.push('duplicate sub-cell ids');
  for (const s of subs) {
    if (s.files.length === 0) reasons.push(`${s.id}: too fine — names no file`);
    for (const f of s.files) {
      if (pathState(f) !== 'missing') continue;
      const dir = dirOf(f);
      if (declared.includes(f) || declaredDirs.has(dir)) continue;
      if (pathState(dir) !== 'dir') reasons.push(`${s.id}: ${f} does not exist and neither does ${dir}/ — pick files from the candidate list`);
    }
    if (!s.doneWhen) reasons.push(`${s.id}: no done-when`);
    else if (countDoneWhenClauses(s.doneWhen) > 1) reasons.push(`${s.id}: more than one done-when clause`);
    if (contract && !subcellContract(contract, s)) reasons.push(`${s.id}: choose one parent core_id and at least one parent edge_id it carries`);
    if (!s.sim.startsWith('eln sim new ')) reasons.push(`${s.id}: no sim line («eln sim new <world>/<SCENE-ID> …»)`);
    for (const d of s.dependsOn) if (!ids.includes(d)) reasons.push(`${s.id}: depends_on unknown ${d}`);
    if (s.dependsOn.includes(s.id)) reasons.push(`${s.id}: depends on itself`);
  }
  // One scene, one done-when for two pieces: the first to pass would turn the other green as well.
  const whole = contract ? [...contract.core, ...contract.edges, ...(contract.universe ?? [])].map(row => row.proof.ref) : [];
  const words = new Set(contract ? [...contract.core.map(row => row.claim), ...contract.edges.map(row => row.case)] : []);
  subs.forEach((s, i) => {
    const scene = subcellScene(s)?.ref, twin = subs.slice(0, i).find(x => scene && subcellScene(x)?.ref === scene), same = subs.slice(0, i).find(x => x.doneWhen && x.doneWhen === s.doneWhen);
    if (contract && !scene) reasons.push(`${s.id}: its sim line names no scene of a known world`);
    if (twin) reasons.push(`${twin.id} and ${s.id} name one scene (${scene}): give each piece its own scene and file`);
    if (scene && whole.includes(scene)) reasons.push(`${s.id}: ${scene} proves the whole parent: name a scene for what this piece builds`);
    if (contract && same) reasons.push(`${same.id} and ${s.id} have the same done-when: say what each piece builds`);
    if (words.has(s.doneWhen)) reasons.push(`${s.id}: its done-when is a row of the parent, word for word: say what this piece builds`);
  });
  if (contract) {
    for (const row of contract.core) if (!subs.some(s => s.coreId === row.id)) reasons.push(`No sub-cell covers core ${row.id}`);
    for (const row of contract.edges) if (!subs.some(s => s.edgeIds?.includes(row.id))) reasons.push(`No sub-cell covers edge ${row.id}`);
  }
  const order = topoOrder(subs.map((s) => ({ ...s, dependsOn: s.dependsOn.filter((d) => ids.includes(d)) })));
  if (!order) reasons.push(`cycle in depends_on: ${cycleOf(subs).join(' → ')}`);
  for (let i = 0; i < subs.length; i++) {
    for (let j = i + 1; j < subs.length; j++) {
      const a = subs[i]!; const b = subs[j]!;
      const shared = a.files.filter((f) => b.files.includes(f));
      if (shared.length === 0) continue;
      if (shared.length === a.files.length && shared.length === b.files.length) reasons.push(`${a.id} and ${b.id}: same files (${shared.join(', ')}) — one sub-cell`);
      else if (order && !ordered(subs, a.id, b.id) && !ordered(subs, b.id, a.id)) reasons.push(`${a.id} and ${b.id} both write ${shared.join(', ')} with no order (add depends_on)`);
    }
  }
  return { ok: reasons.length === 0, reasons, order: order ?? [] };
}

function cycleOf(subs: readonly SubCell[]): string[] {
  const by = new Map(subs.map((s) => [s.id, s]));
  const state = new Map<string, 1 | 2>();
  const path: string[] = [];
  const dfs = (id: string): string[] | null => {
    state.set(id, 1); path.push(id);
    for (const d of by.get(id)?.dependsOn ?? []) {
      if (!by.has(d)) continue;
      if (state.get(d) === 1) return [...path.slice(path.indexOf(d)), d];
      if (!state.has(d)) { const c = dfs(d); if (c) return c; }
    }
    state.set(id, 2); path.pop();
    return null;
  };
  for (const s of subs) if (!state.has(s.id)) { const c = dfs(s.id); if (c) return c; }
  return [];
}

// ---------- sub-cell goals ----------

const lower = (id: string): string => id.toLowerCase();

/** The goal text a child gets for one sub-cell: the sub-cell, its base (main ⊕ each dependency's branch) and the parent's rules. */
export function subcellGoalText(parent: DecomposeGoal, sub: SubCell, plan: DecomposePlan): string {
  const lines = parent.goal.split('\n');
  const parentTitle = (lines.find((l) => l.trim()) ?? parent.id).trim();
  const rulesAt = lines.findIndex((l) => /^Rules\b/.test(l.trim()));
  const rules = rulesAt >= 0 ? lines.slice(rulesAt).join('\n').replaceAll(parent.cellId ?? parent.id, sub.id) : '';
  const branch = `fleet/${lower(sub.id)}`;
  const deps = sub.dependsOn.map((d) => `origin/fleet/${lower(d)}`);
  const n = plan.subcells.findIndex((s) => s.id === sub.id) + 1;
  return [
    `${sub.id} — ${sub.title} (sub-cell ${n}/${plan.subcells.length} of ${parent.cellId ?? parent.id})`,
    '',
    `Parent (context only — do ONLY this sub-cell): ${parentTitle}`,
    `Files: ${sub.files.join(', ')}`,
    `Done-when (cell): ${sub.doneWhen}`,
    `Sim scene: \`${sub.sim}\` — scaffold it, fill run() with literal expectations, run it, flip its expect row to green.`,
    ...(sub.dependsOn.length ? [`Depends on: ${sub.dependsOn.join(', ')} — their branches are your base.`] : []),
    '',
    'Steps:',
    `1. \`git fetch origin main${deps.map((d) => ` ${d.replace('origin/', '')}`).join('')} && git checkout -B ${branch} origin/main${deps.map((d) => ` && git merge --no-edit ${d}`).join('')}\`.`,
    `2. Change only the files above (one more test/sim file next to them is fine). Focused tests + the sim scene green.`,
    `3. Commit \`<type>(<area>): <what> (${sub.id})\` + S/C/Q/A body + trailer \`Co-authored-by: fleet-batch <fleet-batch@elanous.local>\` · \`git push -u origin ${branch}\`.`,
    `4. \`gh pr create --draft --base main --head ${branch} --label elanous:fleet\` · body: parent ${parent.cellId ?? parent.id} · depends on ${sub.dependsOn.join(', ') || 'none'} · done-when · raw test lines · \`지도 갱신 메모: none\`.`,
    '',
    ...(rules ? [rules] : [`Last line of your final reply, exactly: \`CHILD_RESULT ${sub.id} pr=<number> head=<12-char sha> tests=<pass>/<fail> <one-line reason>\``]),
  ].join('\n');
}

// ---------- the decompose prompt ----------

export function decomposePrompt(goal: DecomposeGoal, size: SizeVerdict, policy: FleetDecomposePolicy, rejected: readonly string[] = [],
  candidates: readonly string[] = []): { system: string; user: string } {
  const p = policy.plan;
  const system = [
    'You split one software work cell into sub-cells that a coding agent finishes in one session each.',
    `Rules: ${p.minSubcells}–${p.maxSubcells} sub-cells · each names the repo files it touches (as few as its done-when needs · repo-relative paths that EXIST, or a new file in an existing directory) · each has ONE done-when (one observable check, no «;» lists) ·`,
    'explicit depends_on (ids of earlier sub-cells it needs; no cycles) · two sub-cells that write the same file MUST be ordered by depends_on ·',
    'each has one SimKit line `eln sim new <world>/<SCENE-ID> --cell <SUB-ID> --title "<what the scene proves>"`, a NEW scene of its own (never a name used by another sub-cell or by the parent) ·',
    'its done_when says only what this sub-cell builds, in its own words ·',
    `ids = <PARENT-ID>-<N> upper-kebab. Answer ONLY a JSON object: {"subcells":[{"id","title","files":[],"done_when","depends_on":[],"sim"}]}.`,
  ].join('\n');
  const contract = contractFromGoal(goal);
  const user = [
    ...('value' in contract ? ['Name one parent core_id and the parent edge_ids it carries on each subcell (at least one when the parent has edges).', JSON.stringify(contract.value)] : []),
    `Parent cell id: ${goal.cellId ?? goal.id}`,
    `Size: ${size.reasons.join(' · ') || 'small'} · files named: ${size.files.join(', ') || 'none'}`,
    ...(size.memory_suggestions?.map(s => `Learned edge: ${s}`) ?? []),
    ...(candidates.length ? ['Repo files that match the cell (pick sub-cell files from these, or a NEW file inside one of their directories):', ...candidates.map((f) => `- ${f}`)] : []),
    ...(rejected.length ? ['The previous plan was rejected — fix every point:', ...rejected.map((r) => `- ${r}`)] : []),
    '',
    'Cell text:',
    cellPart(goal.goal, policy),
  ].join('\n');
  return { system, user };
}
