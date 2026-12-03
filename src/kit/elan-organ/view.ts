// kit/elan-organ/view — the read view behind `eln elan organs` (pure: loaded declarations ⊕ state ⊕ last memory note → rows/lines).
import type { LoadedOrgan } from './spec.js';
import type { OrganMemoryNote, OrganState } from './tick.js';

export interface OrganViewRow {
  readonly id: string;
  readonly ok: boolean;
  readonly errors: readonly string[];
  readonly level: string | null;
  readonly phase: 'dormant' | 'active' | 'refused';
  readonly generation: number;
  readonly captain: string | null;
  readonly channel: string | null;
  readonly members: ReadonlyArray<{ readonly role: string; readonly ref: string; readonly resolved: boolean }>;
  readonly verbs: ReadonlyArray<{ readonly verb: string; readonly call: string | null; readonly resolved: boolean }>;
  readonly units: { readonly total: number; readonly done: number };
  readonly taskElans: { readonly running: number; readonly runs: number };
  readonly lastLine: string | null;
  readonly lastTickAt: string | null;
  readonly lastNote: OrganMemoryNote | null;
  /** who supervises the work graph and its ARG bounds. */
  readonly supervisor: string | null;
}

export function organViewRow(o: LoadedOrgan, state: OrganState | null, notes: readonly OrganMemoryNote[]): OrganViewRow {
  const units = Object.values(state?.units ?? {});
  return {
    id: o.name, ok: !!o.spec, errors: o.errors, level: o.spec?.level ?? null,
    phase: !o.spec ? 'refused' : state?.phase ?? 'dormant', generation: state?.generation ?? 0,
    captain: state?.captain ? `${state.captain.role}:${state.captain.key}` : null, channel: state?.channel?.name ?? null,
    members: o.members.map(m => ({ role: m.role, ref: m.ref, resolved: m.resolved })),
    verbs: o.verbs.map(v => ({ verb: v.verb, call: v.call, resolved: v.resolved })),
    units: { total: units.length, done: units.filter(u => u.done).length },
    taskElans: { running: (state?.slots ?? []).filter(s => s.status === 'running').length, runs: state?.runsUsed ?? 0 },
    lastLine: state?.lastLine ?? null, lastTickAt: state?.lastTickAt ?? null, lastNote: notes.at(-1) ?? null,
    supervisor: o.spec ? `${o.spec.supervisor.ref} (down → captain) · ARG ≤${o.spec.supervisor.arg.maxEdits} edits/run · kinds ${o.spec.supervisor.arg.allowedKinds.join(',')} · authority ${o.spec.supervisor.arg.authority.join(',')}` : null,
  };
}

export function organViewLines(r: OrganViewRow): string[] {
  if (!r.ok) return [`${r.id}  refused — ${r.errors.join(' · ')}`];
  const lines = [
    `${r.id}  ${r.level} · ${r.phase}${r.generation ? ` g${r.generation}` : ''}${r.captain ? ` · captain ${r.captain}` : ''}${r.channel ? ` · channel ${r.channel}` : ''}`,
    `  members  ${r.members.map(m => `${m.role}=${m.ref}${m.resolved ? '' : '(unresolved)'}`).join(' · ')}`,
    `  graph    work graph = verbs as subgraph units → autopsy → supervise · supervisor ${r.supervisor}`,
    `  verbs    ${r.verbs.map(v => `${v.verb}=${v.call ?? '(not in the verb catalog)'}`).join(' → ')}`,
  ];
  if (r.phase === 'active') lines.push(`  now      units ${r.units.done}/${r.units.total} done · task Elans ${r.taskElans.running} running · runs ${r.taskElans.runs}`);
  if (r.lastLine) lines.push(`  last     ${r.lastTickAt ?? '-'} ${r.lastLine}`);
  if (r.lastNote) lines.push(`  memory   g${r.lastNote.generation} ${r.lastNote.at} — ${r.lastNote.lesson}`);
  return lines;
}
