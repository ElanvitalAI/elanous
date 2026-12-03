// GUARDIAN-V4 ① 서브 병렬 틱 (대표 12-01 22:0x «수호자 자체가 v4 에서 … 동시성·견고성·자율성»).
//
// S: runSubAgents (subagents.ts) runs the due subs one after another inside the body's tick — one slow sub (an ssh probe ·
//    a key refresh) holds every other sub, and the tick's time is the SUM of the subs.
// C: subs never wait on each other · each sub has its own time budget · a sub that throws or runs out of budget fails
//    ALONE (its line closed as a failure · retried · an incident after the retries) — the body and the other subs go on.
// A: runSubAgentsParallel — the same spawn ledger and KPI rows as runSubAgents, every due sub started at once, each raced
//    against its budget (agent.yaml sub_tick_budget_sec), retried up to sub_retry_max, and the tick's own timing reported
//    (wall vs. sum) so «parallel» is a measured fact, not a claim.
import type { KpiRow, SpawnLedger, SubAgentId, SubAgentResult, SubAgentSpec } from '../../guardian-agent/subagents.js';

/** `signal` aborts when the sub's budget runs out — a runner that owns a child process kills it there (sub-child.ts). */
export type AsyncSubAgentRunner = (ctx: { readonly signal: AbortSignal }) => SubAgentResult | Promise<SubAgentResult>;

export interface SubTickOutcome {
  readonly agent: SubAgentId;
  readonly ok: boolean;
  /** 'ok' · 'threw' · 'budget' — the last attempt's end */
  readonly end: 'ok' | 'threw' | 'budget';
  readonly attempts: number;
  readonly ms: number;
}
export interface SubTickReport {
  readonly ran: KpiRow[];
  readonly reaped: string[];
  readonly outcomes: SubTickOutcome[];
  /** subs that failed every attempt — the body raises one incident each */
  readonly incidents: SubAgentId[];
  readonly timing: { readonly wallMs: number; readonly sumMs: number };
}

class BudgetExceeded extends Error {}

function withBudget<T>(run: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  const ac = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const t = new Promise<never>((_, rej) => { timer = setTimeout(() => { ac.abort(); rej(new BudgetExceeded(`budget ${ms}ms exceeded`)); }, ms); });
  return Promise.race([run(ac.signal), t]).finally(() => clearTimeout(timer));
}

export async function runSubAgentsParallel(input: {
  due: Array<{ spec: SubAgentSpec; why: string }>;
  runners: Partial<Record<SubAgentId, AsyncSubAgentRunner>>;
  ledger: SpawnLedger;
  now: Date;
  resource: (spec: SubAgentSpec) => string;
  budgetMs: number;
  retryMax: number;
  clock?: () => number;
}): Promise<SubTickReport> {
  const clock = input.clock ?? (() => performance.now());
  const at = input.now.toISOString(); const nowMs = input.now.getTime();
  const reaped: string[] = [];
  for (const l of input.ledger.openLines()) if (nowMs - Date.parse(l.at) > l.ttlMin * 60_000) { input.ledger.close(l, `reaped by parent — TTL ${l.ttlMin}m passed without close`, at); reaped.push(l.id); }

  const t0 = clock();
  const one = async ({ spec, why }: { spec: SubAgentSpec; why: string }): Promise<{ row: KpiRow; outcome: SubTickOutcome }> => {
    const runner = input.runners[spec.id];
    const line = input.ledger.open({ agent: spec.id, by: 'GUARDIAN', why, resource: input.resource(spec), ttlMin: spec.ttlMin, at });
    const s0 = clock();
    let result: SubAgentResult = { kpi: { value: 'not built yet', ok: null }, actions: [] };
    let end: SubTickOutcome['end'] = 'ok'; let attempts = 0;
    if (runner) {
      for (;;) {
        attempts++;
        try {
          // a sync runner's throw surfaces here as a rejected promise — never escapes into the body or a sibling
          result = await withBudget(signal => Promise.resolve().then(() => runner({ signal })), input.budgetMs);
          end = 'ok'; break;
        } catch (e) {
          end = e instanceof BudgetExceeded ? 'budget' : 'threw';
          result = { kpi: { value: `${end === 'budget' ? 'budget' : 'error'} ${(e instanceof Error ? e.message : String(e)).slice(0, 80)}`, ok: false }, actions: [] };
          if (attempts > input.retryMax) break;
        }
      }
    }
    const ms = Math.round(clock() - s0);
    input.ledger.close(line, `${result.kpi.ok === false ? 'KPI miss' : result.kpi.ok ? 'KPI ok' : 'KPI ?'} · ${result.kpi.value}${attempts > 1 ? ` · attempts ${attempts}` : ''}${result.actions.length ? ` · ${result.actions.slice(0, 4).join(' · ')}` : ''}`, at);
    return {
      row: { agent: spec.id, name: spec.name, kpi: spec.kpi, value: result.kpi.value, ok: result.kpi.ok, lastSpawn: at, why },
      outcome: { agent: spec.id, ok: end === 'ok', end, attempts, ms },
    };
  };
  const done = await Promise.all(input.due.map(one));
  const wallMs = Math.round(clock() - t0);
  const outcomes = done.map(d => d.outcome);
  return {
    ran: done.map(d => d.row),
    reaped,
    outcomes,
    incidents: outcomes.filter(o => !o.ok && o.end !== 'ok').map(o => o.agent),
    timing: { wallMs, sumMs: outcomes.reduce((a, o) => a + o.ms, 0) },
  };
}
