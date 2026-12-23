import { readMemory, suggestReResolveEdges } from '../kit/immune/memory-ledger.js';
import { declaredAtomicInvariant, moduleOf } from '../self-dev/goal-rubric.js';
import { productFiles, type FleetDecomposePolicy } from './fleet-decompose-policy.js';

// ---------- the cell text ----------

export interface ParsedCell {
  /** One invariant that requires all named modules to change together. */
  readonly atomicInvariant?: string;
  readonly title: string;
  /** Repo paths the text names (deduplicated · in order). */
  readonly namedFiles: readonly string[];
  /** The cell's own done-when line (null = none found). */
  readonly doneWhen: string | null;
  readonly doneWhenClauses: number;
  readonly openQuestions: readonly string[];
  readonly titleScopeItems: number;
}

const PATH_TOKEN = /(?:^|[\s`'"(\[])((?:src|scripts|graphs|apps|docs|test|packages)\/[\w@.\-/]+\.[a-z]{1,5})(?=$|[\s`'",)\]:;]|\.(?:\s|$))/gm;
const startsWithHeader = (line: string, headers: readonly string[]): string | null => {
  const l = line.replace(/^[\s>*#-]+/, '');
  for (const h of headers) if (l.toLowerCase().startsWith(h.toLowerCase())) return l.slice(h.length).replace(/^\s*(?:\([^)]*\))?\s*[:：]?\s*/, '');
  return null;
};

/** Clauses of one done-when line: «(a) … (b) …» markers, else «;» / « · » separated parts. */
export function countDoneWhenClauses(text: string): number {
  const t = text.trim();
  if (!t) return 0;
  const markers = t.match(/(?:^|\s)\([a-z]\)\s/g);
  if (markers && markers.length >= 2) return markers.length;
  return t.split(/\s*;\s*|\s+·\s+/).filter((x) => x.trim()).length;
}

/** The cell part of a goal: everything above the launcher's wrapper (size.wrapper_headers). */
export function cellPart(text: string, policy: Pick<FleetDecomposePolicy, 'size'>): string {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => policy.size.wrapperHeaders.some((h) => l.trim().startsWith(h)));
  return (at < 0 ? lines : lines.slice(0, at)).join('\n');
}

export function parseCellText(goalText: string, policy: FleetDecomposePolicy): ParsedCell {
  const text = cellPart(goalText, policy);
  const lines = text.split('\n');
  const title = (lines.find((l) => l.trim()) ?? '').trim();
  const named: string[] = [];
  for (const m of text.matchAll(PATH_TOKEN)) { const p = m[1]!.replace(/[.]+$/, ''); if (!named.includes(p)) named.push(p); }
  let doneWhen: string | null = null;
  const openQuestions: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (doneWhen === null) {
      const dw = startsWithHeader(line, policy.size.doneWhenHeaders);
      if (dw !== null && dw.trim()) doneWhen = dw.trim();
    }
    const oq = startsWithHeader(line, policy.size.openQuestionHeaders);
    if (oq !== null) {
      if (oq.trim() && !/^(?:none|없음|-)$/i.test(oq.trim())) openQuestions.push(oq.trim());
      for (let j = i + 1; j < lines.length; j++) {
        const next = lines[j]!;
        if (!next.trim()) break;
        const bullet = /^\s*(?:[-*•]|\d+[.)])\s+(.+)$/.exec(next);
        if (!bullet) break;
        openQuestions.push(bullet[1]!.trim());
      }
    }
  }
  const head = title.replace(/\([^)]*\)/g, ' ').replace(/`[^`]*`/g, ' ');
  const afterId = head.includes(' — ') ? head.split(' — ').slice(1).join(' — ') : head;
  const sep = new RegExp(policy.size.titleSeparators.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'));
  const titleScopeItems = Math.max(0, ...afterId.split(' — ').map((seg) => seg.split(sep).filter((x) => x.trim()).length));
  const doneWhenClauses = doneWhen ? countDoneWhenClauses(doneWhen) : 0;
  const atomicInvariant = doneWhenClauses === 1 ? declaredAtomicInvariant(text) : undefined;
  return { title, namedFiles: named, doneWhen, doneWhenClauses, openQuestions, titleScopeItems, ...(atomicInvariant ? { atomicInvariant } : {}) };
}

// ---------- size ----------

export interface DecomposeGoal {
  readonly id: string;
  readonly goal: string;
  readonly contract?: unknown;
  readonly cellId?: string;
  /** Set on a sub-cell — never sized or split again. */
  readonly parent?: string;
  readonly files?: readonly string[];
  /** FLEET-DECOMPOSE-FLEET-FAILURES: the failures the caller counted across the whole fleet (the conductor's attempts) — the host's
   *  own outcomes ledger only sees the runs on this host, so a cell retried host to host never reached big_at.past_failures. */
  readonly pastFailures?: number;
}

export type SizeClass = 'small' | 'big';

export interface SizeVerdict {
  readonly kind: 'cell' | 'subcell';
  readonly size_class: SizeClass;
  readonly open_questions: number;
  readonly past_failures: number;
  readonly named_files: number;
  readonly radius_files: number;
  readonly done_when_clauses: number;
  readonly title_scope_items: number;
  /** Files the goal lists itself (goals-file `files:` · existing or new). */
  readonly listed_files: number;
  /** Author-declared invariant accepted as one CORE across modules. */
  readonly atomic_invariant?: string;
  /** Short explicit file list with no independent acceptance clauses at the big bound. */
  readonly as_is: boolean;
  /** Each bound reached, e.g. «past_failures 4 ≥ 2». Retained for atomic CORE decisions. */
  readonly reasons: readonly string[];
  readonly files: readonly string[];
  readonly questions: readonly string[];
  readonly memory_suggestions?: readonly string[];
}

export function sizeGoal(input: {
  readonly goal: DecomposeGoal;
  readonly parsed: ParsedCell;
  /** Named files that exist in the repo (the caller filters). */
  readonly files: readonly string[];
  readonly radiusFiles: number;
  readonly pastFailures: number;
}, policy: FleetDecomposePolicy): SizeVerdict {
  const b = policy.size.bigAt;
  const m = {
    past_failures: input.pastFailures,
    named_files: productFiles(policy, input.files).length,
    radius_files: input.radiusFiles,
    done_when_clauses: input.parsed.doneWhenClauses,
    title_scope_items: input.parsed.titleScopeItems,
  };
  const bound: Record<keyof typeof m, number> = { past_failures: b.pastFailures, named_files: b.namedFiles, radius_files: b.radiusFiles,
    done_when_clauses: b.doneWhenClauses, title_scope_items: b.titleScopeItems };
  const isSub = !!input.goal.parent?.trim();
  const listed = new Set(input.goal.files ?? []).size, listedProduct = new Set(productFiles(policy, input.goal.files ?? [])).size;
  // A short file list is scoped for one capsule unless the acceptance clauses reach the split bound.
  const modules = new Set([...input.parsed.namedFiles, ...(input.goal.files ?? [])].map(moduleOf));
  const atomicInvariant = !isSub && modules.size > 1 ? input.parsed.atomicInvariant : undefined;
  const asIs = !isSub && !atomicInvariant && listed > 0 && listedProduct <= policy.size.asIsMaxListedFiles
    && m.done_when_clauses < b.doneWhenClauses;
  const reasons = isSub || asIs ? [] : (Object.keys(m) as (keyof typeof m)[]).filter((k) => m[k] >= bound[k]).map((k) => `${k} ${m[k]} ≥ ${bound[k]}`);
  const paths = [...input.files, ...input.parsed.namedFiles, ...(input.goal.files ?? [])];
  const memorySuggestions = paths.length ? suggestReResolveEdges(paths, readMemory()) : [];
  return { kind: isSub ? 'subcell' : 'cell', size_class: reasons.length > 0 && !atomicInvariant ? 'big' : 'small', open_questions: isSub ? 0 : input.parsed.openQuestions.length,
    ...m, listed_files: listed, as_is: asIs, ...(atomicInvariant ? { atomic_invariant: atomicInvariant } : {}), reasons, files: input.files, questions: isSub ? [] : input.parsed.openQuestions,
    ...(memorySuggestions.length ? { memory_suggestions: memorySuggestions } : {}) };
}
