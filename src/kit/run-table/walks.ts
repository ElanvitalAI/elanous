// WALKS-IN-THE-LEDGER — what each body did on its graph (graphs/goal-flow/body-wrap.yaml): where it went, what sent it back and whether it
// went on after the repair. S: a body writes its walk in front of its answer. C: the harvest dropped it, so a person kept the table by hand.
// Q: how often does a repair bring a walk on, for each reason? A: the harvest keeps the line on the goal's outcome, and this file reads it.
// Observe = `eln fleet runs` · judge = graphs/policies/body-wrap.yaml (a reason with no rule of its own ends as `…-other`) · recover = that
// reason gets a rule; its first line is kept here so that the rule can be written.

export interface WalkBack { readonly step: string; readonly code: string; /** the first line of a refusal no rule names */ readonly said: string | null; /** the step went on, or refused for another reason */ readonly fixed: boolean }
export interface Walk { readonly path: readonly string[]; readonly back: readonly WalkBack[]; readonly repairs: number; /** the last step that is written down */ readonly last: string }
export interface WalkRow extends Walk {
  readonly goal: string; readonly body: string; readonly host: string; readonly brain: string | null; readonly at: string; readonly minutes: number | null;
  readonly end: string; readonly pr: number | null; /** null = the record of what landed could not be read */ readonly landed: boolean | null;
}
export interface WalkRate { readonly reason: string; readonly times: number; readonly fixed: number; readonly said: readonly string[] }
export interface Walked { readonly rows: readonly WalkRow[]; readonly rates: readonly WalkRate[]; /** bodies that ended in this time, and those of them that walked the graph */ readonly ended: Readonly<Record<string, { readonly all: number; readonly walked: number }>> }

const HEAD = 'body-wrap: ', LONGEST = 6000;   // not-policy: a walk has at most a few dozen steps
/** The line of the walk in an answer, as the harvest keeps it. */
export const walkLine = (reply: unknown): string | null => {
  if (typeof reply !== 'string' || !reply.startsWith(HEAD)) return null;
  return reply.split('\n', 1)[0]!.slice(HEAD.length, LONGEST);
};
/** One step as the walk writes it. A refusal no rule names carries its first line, or nobody can write the rule. */
export function walkStep(row: { readonly step: string; readonly outcome: string; readonly code?: string; readonly why?: string }): string {
  const said = row.outcome === 'refused' && row.code?.endsWith('-other') ? (row.why ?? '').split('\n').map(l => l.trim()).find(Boolean)?.replace(/→|«|»/gu, ' ').slice(0, 160) : undefined;
  return [row.step, row.outcome, row.code ?? (row.why && `(${row.why})`), said && `«${said}»`].filter(Boolean).join(' ');
}
export function readWalk(line: string): Walk {
  const steps = line.split(' → ').map(s => { const [, step = '', outcome = '', rest = ''] = /^(\S+) (\S+)(?: (.*))?$/u.exec(s.trim()) ?? []; return { step, outcome, rest }; }).filter(s => s.step);
  const back = steps.flatMap((s, i): WalkBack[] => {
    if (s.outcome !== 'refused') return [];
    const code = s.rest.split(' ', 1)[0]!, next = steps.slice(i + 1).find(n => n.step === s.step);
    return [{ step: s.step, code, said: /«(.*)»/u.exec(s.rest)?.[1] ?? null, fixed: !!next && !(next.outcome === 'refused' && next.rest.split(' ', 1)[0] === code) }];
  });
  const last = steps.at(-1);
  return { path: steps.map(s => `${s.step} ${s.outcome}`), back, repairs: steps.filter(s => s.step === 'repair' && s.outcome === 'ok').length, last: last ? `${last.step} ${last.outcome}` : 'not read' };
}

interface Ended { readonly goal: string; readonly class: string; readonly reason: string; readonly wallMin: number | null; readonly body: string; readonly walk?: string; readonly brainRan?: string }
interface EndedBatch { readonly host: string; readonly finishedAt?: string; readonly outcomes?: readonly Ended[]; readonly produced?: Readonly<Record<string, string>>; readonly brain?: { model?: string } | null; readonly brainRan?: string; readonly resourceBody?: string }
export function walksOf(batches: Iterable<EndedBatch>, goals: Readonly<Record<string, { pr?: number | null } | undefined>>, now: Date, ms: number): Omit<Walked, 'rates'> {
  const rows: WalkRow[] = [], ended: Record<string, { all: number; walked: number }> = {};
  for (const b of batches) {
    if (!b.finishedAt || +now - Date.parse(b.finishedAt) >= ms) continue;
    for (const o of b.outcomes ?? []) {
      const body = b.resourceBody ?? o.body, n = ended[body] ??= { all: 0, walked: 0 };
      n.all++;
      if (!o.walk) continue;
      n.walked++;
      const pr = Number(/^pr:(\d+)$/u.exec(b.produced?.[o.goal] ?? '')?.[1]) || (o.class === 'pr' ? goals[o.goal]?.pr ?? (Number(/#(\d+)/u.exec(o.reason)?.[1]) || null) : null);
      rows.push({ goal: o.goal, body, host: b.host, brain: o.brainRan ?? b.brainRan ?? b.brain?.model ?? null, at: b.finishedAt, minutes: o.wallMin, end: o.class, pr, landed: null, ...readWalk(o.walk) });
    }
  }
  return { rows: rows.sort((a, b) => b.at.localeCompare(a.at)), ended };
}
/** Per reason: how often it sent a body back, and how often the walk went on after the repair. */
export function walkRates(rows: readonly WalkRow[]): WalkRate[] {
  const by = new Map<string, { times: number; fixed: number; said: Set<string> }>();
  for (const { step, code, said, fixed } of rows.flatMap(r => r.back)) {
    const key = `${step}/${code}`, n = by.get(key) ?? { times: 0, fixed: 0, said: new Set<string>() };
    n.times++; if (fixed) n.fixed++; if (said) n.said.add(said);
    by.set(key, n);
  }
  return [...by].map(([reason, n]) => ({ reason, times: n.times, fixed: n.fixed, said: [...n.said] })).sort((a, b) => b.times - a.times || a.reason.localeCompare(b.reason));
}
