import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';

export interface CpuProcess {
  pid: number;
  ppid: number;
  seconds: number;
  command: string;
}

/** Parse the portable `ps -eo pid,ppid,time,command` output. */
export function parsePs(text: string): CpuProcess[] {
  const rows: CpuProcess[] = [];
  for (const line of text.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+((?:\d+-)?\d+(?::\d+){1,2}(?:\.\d+)?)\s+(.+?)\s*$/.exec(line);
    if (!match) continue;
    const [, pid, ppid, rawTime, command] = match;
    const [days, time] = rawTime!.includes('-') ? rawTime!.split('-') : ['0', rawTime!];
    const parts = time!.split(':').map(Number);
    const seconds = parts.reduce((total, part) => total * 60 + part, 0) + Number(days) * 86_400;
    if (!Number.isFinite(seconds)) continue;
    rows.push({ pid: Number(pid), ppid: Number(ppid), seconds, command: command! });
  }
  return rows;
}

export interface CpuRule {
  category: string;
  pattern: string;
  inherit?: boolean;
}

const commandDigest = (command: string): string => `sha256:${createHash('sha256').update(command).digest('hex')}`;

/** Compute CPU consumed between two process snapshots; counters that reset are not charged. */
export function cpuByCategory(previous: readonly CpuProcess[], current: readonly CpuProcess[], rules: readonly CpuRule[], other: string): Record<string, number> {
  const before = new Map(previous.map(row => [row.pid, row]));
  const rows = new Map(current.map(row => [row.pid, row]));
  const compiled = rules.map(rule => ({ category: rule.category, inherit: rule.inherit, pattern: new RegExp(rule.pattern) }));
  const totals: Record<string, number> = Object.fromEntries([...rules.map(rule => rule.category), other].map(category => [category, 0]));
  for (const row of current) {
    const old = before.get(row.pid);
    if (!old || (old.command !== row.command && old.command !== commandDigest(row.command)) || old.ppid !== row.ppid || row.seconds < old.seconds) continue;
    const ownRule = compiled.find(rule => rule.pattern.test(row.command));
    let ancestor: CpuProcess | undefined = ownRule?.inherit ? rows.get(row.ppid) : row;
    const seen = new Set<number>(ownRule?.inherit ? [row.pid] : []);
    let category: string | undefined;
    while (ancestor && !seen.has(ancestor.pid)) {
      seen.add(ancestor.pid);
      category = compiled.find(rule => rule.pattern.test(ancestor!.command))?.category;
      if (category) break;
      ancestor = rows.get(ancestor.ppid);
    }
    totals[category ?? ownRule?.category ?? other]! += row.seconds - old.seconds;
  }
  return totals;
}

export interface CpuBudgetRule extends CpuRule {
  owner: string;
  budget: number;
}

export interface CpuBudgetState {
  at: number;
  processes: readonly CpuProcess[];
  window: string;
  sent: readonly string[];
}

export interface CpuBudgetResult {
  status: 'baseline' | 'measured' | 'invalid-time';
  totals: Record<string, number>;
  lines: string[];
  cards: Array<{ category: string; owner: string; value: number; budget: number }>;
  breached: string[];
  state: CpuBudgetState;
}

/** One observation window; callers persist the returned state and deliver its cards. */
export function evaluateCpuBudget(input: {
  previous: CpuBudgetState | null;
  at: number;
  window: string;
  processes: readonly CpuProcess[];
  rules: readonly CpuBudgetRule[];
  other: string;
}): CpuBudgetResult {
  const { previous, at, window, processes, rules, other } = input;
  const state: CpuBudgetState = { at, window, processes, sent: previous?.window === window ? previous.sent : [] };
  if (!previous) return { status: 'baseline', totals: {}, lines: [], cards: [], breached: [], state };
  if (!Number.isFinite(at) || at <= previous.at) return { status: 'invalid-time', totals: {}, lines: [], cards: [], breached: [], state: previous };
  const elapsedHours = (at - previous.at) / 3_600_000;
  const deltas = cpuByCategory(previous.processes, processes, rules, other);
  const totals = Object.fromEntries(Object.entries(deltas).map(([key, value]) => [key, value / elapsedHours]));
  const cards: CpuBudgetResult['cards'] = [];
  const sent = new Set(state.sent);
  for (const rule of rules) {
    const value = totals[rule.category] ?? 0;
    if (value > rule.budget && !sent.has(rule.category)) {
      cards.push({ category: rule.category, owner: rule.owner, value, budget: rule.budget });
      sent.add(rule.category);
    }
  }
  return {
    status: 'measured', totals,
    lines: Object.entries(totals).map(([category, value]) => `hq_cpu_s_per_h{category="${category}"} ${value}`),
    cards, breached: [...new Set(rules.filter(rule => (totals[rule.category] ?? 0) > rule.budget).map(rule => rule.category))], state: { ...state, sent: [...sent] },
  };
}

export function loadCpuBudgetPolicy(agentFile = resolve(import.meta.dir, '../../../graphs/loop-agents/guardian/agent.yaml')): { rules: CpuBudgetRule[]; other: string } {
  const definition = parse(readFileSync(agentFile, 'utf8'));
  const section = definition?.hq_cpu_budget;
  if (!Array.isArray(definition?.kpis) || !definition.kpis.some((row: { name?: string }) => row.name === 'hq_cpu_s_per_h')) throw new Error('HQ CPU KPI is not declared');
  if (!Array.isArray(section?.rules) || typeof section.other !== 'string') throw new Error('invalid HQ CPU budget policy');
  const rules: CpuBudgetRule[] = section.rules.map((rule: CpuRule & { owner: string }) => {
    if (!rule.category || !rule.pattern || !rule.owner) throw new Error('invalid HQ CPU budget rule');
    const budget = definition?.policies?.[`hq_cpu_budget_${rule.category}`];
    if (!Number.isFinite(budget) || budget <= 0) throw new Error(`invalid HQ CPU budget for ${rule.category}`);
    new RegExp(rule.pattern);
    return { ...rule, budget };
  });
  return { rules, other: section.other };
}

/** Run one sample, persist the baseline, and post each successfully delivered breach once per UTC hour. */
export function sampleCpuBudget(input: {
  stateRoot: string;
  now: Date;
  post: (key: string, owner: string, body: string) => number | null;
  ps?: () => string;
  agentFile?: string;
}): CpuBudgetResult {
  const file = join(input.stateRoot, 'loop-agents', 'guardian', 'hq-cpu-budget.json');
  let previous: CpuBudgetState | null = null;
  try { previous = JSON.parse(readFileSync(file, 'utf8')) as CpuBudgetState; } catch { /* first sample */ }
  const policy = loadCpuBudgetPolicy(input.agentFile);
  const text = input.ps ? input.ps() : execFileSync('ps', ['-eo', 'pid,ppid,time,command'], { encoding: 'utf8' });
  const processes = parsePs(text);
  if (!processes.length) throw new Error('ps returned no parseable processes');
  const window = input.now.toISOString().slice(0, 13);
  const result = evaluateCpuBudget({ previous, at: input.now.getTime(), window, processes, ...policy });
  const failed = new Set<string>();
  for (const card of result.cards) {
    const key = `hq-cpu-budget:${window}:${card.category}`;
    if (input.post(key, card.owner, `[HQ CPU] ${card.category}: ${card.value} CPU-s/h > ${card.budget} CPU-s/h — 범주 부하를 줄이거나 외부로 옮겨 주세요.`) === null) failed.add(card.category);
  }
  const state = { ...result.state, processes: result.state.processes.map(row => ({ ...row, command: row.command.startsWith('sha256:') ? row.command : commandDigest(row.command) })), sent: result.state.sent.filter(category => !failed.has(category)) };
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(state));
  renameSync(temp, file);
  return { ...result, state };
}
