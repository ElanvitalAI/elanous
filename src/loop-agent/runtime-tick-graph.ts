/** One wake of the body (the trigger runs this). */
/** The steps one tick walks (LOOP-AGENT v3 · agent.yaml `body:` names them as node kinds `loop-agent.<step>`). */
export const TICK_STEPS = ['observe', 'act', 'learn', 'judge', 'finish'] as const;
export type TickStep = typeof TICK_STEPS[number];
/** observe → ok | breach | unknown | off | error · every other step → ok. */
export type StepOutcome = 'ok' | 'breach' | 'unknown' | 'off' | 'error';
export interface TickGraph { readonly entry: string; readonly terminal: readonly string[]; readonly nodes: readonly { readonly node_id: string; readonly step: TickStep | 'gate'; readonly max_visits?: number; /** the agent.yaml node kind (a kind with a node runner in tickAgent opts runs it) */ readonly kind?: string }[]; readonly edges: readonly { readonly from: string; readonly map: Readonly<Record<string, string>> }[] }

/** The v2 tick as a graph: observe → act → learn → judge → finish (off / error → finish). agent.yaml may reorder or drop steps. */
const TICK_DONE = 'done';
const nextStep = (s: TickStep): string => TICK_STEPS[TICK_STEPS.indexOf(s) + 1] ?? TICK_DONE;
export const DEFAULT_TICK_GRAPH: TickGraph = {
  entry: TICK_STEPS[0], terminal: [TICK_DONE],
  nodes: [...TICK_STEPS.map(s => ({ node_id: s, step: s })), { node_id: TICK_DONE, step: 'gate' as const }],
  edges: TICK_STEPS.map((s): { from: string; map: Record<string, string> } => ({ from: s, map: s === 'observe'
    ? { ok: nextStep(s), breach: nextStep(s), unknown: nextStep(s), off: 'finish', error: 'finish' }
    : { ok: nextStep(s) } })),
};
