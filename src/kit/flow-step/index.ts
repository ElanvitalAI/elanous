// FLOW-STEP — how an organ of the fleet era works: one number it answers for, one step for each cause of what waits, and a look
// at that cause afterwards (내부 문서 `ELAN-ORGANS` · CEO 12-23 21:3x). DSP, BRD, GUARDIAN, GATE and REVIEW use this one copy.
//
// S: DSP moved its largest hold one step at a time (SEATS-AND-GOALS-MEET). C: four more organs need the same, and nobody looked whether a step
//    had helped. Q: what is the same for all? A: this file. An organ brings what waits, its number and the ways it has for each cause. It never
//    waits for a step: the next tick reads what became of it.
// 세 얼굴: 관측 = the row (number · causes · steps with the count before and after) / 판단 근거 = the organ's own policies /
//          수복과 인계 = a step that did not help is taken back and the next way is tried · no way left → one repair for the cause ·
//          two repairs and still there → RUN-DOCTOR, once.

export interface Held { readonly id: string; readonly code: string; /** when it began to wait */ readonly since: string; readonly why: string; readonly laneCap?: import('../gate-desk/index.js').LaneCapDiagnostic }
export interface Act { readonly at: string; readonly code: string; readonly way: string; readonly ids: readonly string[]; /** how many this cause held at the step, and at the first look after `settleMs` */ readonly before: number; readonly after?: number; readonly helped?: boolean }
export interface FlowRow {
  readonly at: string; /** the organ's number; null = not measured */ readonly value: number | null; /** null = what waits was not read */ readonly held: Readonly<Record<string, number>> | null;
  readonly acts: readonly Act[]; /** repairs opened for a cause that has not gone since */ readonly repairs?: Readonly<Record<string, number>>;
}
export interface FlowStep { readonly code: string; readonly way: string; readonly ids: readonly string[]; /** Evidence only, separate from action ids. */ readonly heldIds?: readonly string[]; readonly count: number; readonly oldestMin: number; readonly why: string }
export interface FlowPolicy {
  /** a thing that waited this long is held */ readonly lateMs: number;
  /** a step is judged after this long; until then its cause gets no other */ readonly settleMs: number;
  /** a cause whose repair is open rests this long */ readonly restMs: number;
  /** ids one step names at most, the longest waiting first */ readonly idsMax: number;
  /** repairs of one cause before RUN-DOCTOR gets it */ readonly repairsMax: number;
  /** What a way changes. Two steps that change the same thing do not run side by side. Default: every cause its own. */ readonly touches?: (code: string, way: string) => string;
}
/** The last way of every cause: one repair of the cause itself. */
export const REPAIR = 'repair';
/** The cause outlived its repairs: RUN-DOCTOR gets it with what was tried, once. */
export const DOCTOR = 'doctor';
const LAST: readonly string[] = [REPAIR, DOCTOR];

/** `ways(code)` = what the organ itself can do for a cause, the first one first; null = this cause waits rightly and is left alone.
 *  A step is judged by the count of its own cause, so steps for different causes run side by side. */
export function nextFlowSteps(held: readonly Held[] | null, value: number | null, last: FlowRow | null, p: FlowPolicy, ways: (code: string) => readonly string[] | null, now: Date): { row: FlowRow; steps: readonly FlowStep[]; undo: readonly Act[] } {
  const at = now.toISOString(), age = (t: string) => +now - Date.parse(t);
  const kept = (last?.acts ?? []).filter(a => age(a.at) < p.restMs);
  // Not read is not «nothing waits»: nothing is judged and no step is taken.
  if (!held) return { row: { at, value, held: null, acts: kept, repairs: last?.repairs ?? {} }, steps: [], undo: [] };
  const causes = new Map<string, Held[]>();
  for (const h of held) if (age(h.since) >= p.lateMs) causes.set(h.code, [...(causes.get(h.code) ?? []), h]);
  const undo: Act[] = [];
  const acts = kept.map(a => {
    if (LAST.includes(a.way) || a.after !== undefined || age(a.at) < p.settleMs) return a;
    const after = causes.get(a.code)?.length ?? 0, seen = { ...a, after, helped: after < a.before };
    if (!seen.helped) undo.push(seen);
    return seen;
  });
  const repairs = Object.fromEntries(Object.entries(last?.repairs ?? {}).filter(([c]) => causes.has(c) || acts.some(a => a.code === c)));
  const row: FlowRow = { at, value, held: Object.fromEntries([...causes].map(([c, hs]) => [c, hs.length])), acts, repairs };
  const touch = p.touches ?? (code => code), open = acts.filter(a => !LAST.includes(a.way) && a.after === undefined);
  const busy = new Set(open.map(a => touch(a.code, a.way))), steps: FlowStep[] = [];
  for (const [code, hs] of [...causes].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))) {
    const own = ways(code), tried = acts.filter(a => a.code === code), made = repairs[code] ?? 0;
    if (!own || open.some(a => a.code === code) || undo.some(a => a.code === code) || tried.some(a => LAST.includes(a.way))) continue;
    let way = own.find(w => !tried.some(a => a.way === w && a.helped === false)) ?? REPAIR;
    // The same way is not used on the same thing twice; another way may be.
    const named = new Set(tried.flatMap(a => (a.way === way ? a.ids : []))), next = hs.filter(h => !named.has(h.id)).sort((a, b) => a.since.localeCompare(b.since));
    if (!next.length) way = REPAIR;
    if (way === REPAIR && made > p.repairsMax) continue;   // RUN-DOCTOR has it
    if (way === REPAIR && made === p.repairsMax) way = DOCTOR;
    if (busy.has(touch(code, way))) continue;
    busy.add(touch(code, way));
    const heldIds = [...hs].sort((a, b) => a.since.localeCompare(b.since)).slice(0, p.idsMax).map(h => h.id);
    steps.push({ code, way, ids: LAST.includes(way) ? heldIds : next.slice(0, p.idsMax).map(h => h.id),
      ...(LAST.includes(way) ? { heldIds } : {}), count: hs.length,
      oldestMin: Math.round(Math.max(...hs.map(h => age(h.since))) / 60_000), // not-policy: milliseconds to minutes
      why: hs[0]!.why });
  }
  return { row, steps, undo };
}

/** The row with the step written down. An organ writes this after the step was really taken. */
export function withAct(row: FlowRow, step: FlowStep): FlowRow {
  return { ...row, acts: [...row.acts, { at: row.at, code: step.code, way: step.way, ids: step.ids, before: step.count }],
    repairs: LAST.includes(step.way) ? { ...row.repairs, [step.code]: (row.repairs?.[step.code] ?? 0) + 1 } : row.repairs };
}
