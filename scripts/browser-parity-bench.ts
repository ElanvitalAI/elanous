#!/usr/bin/env bun
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

interface Policy { schema: number; arms: string[]; timeoutMs: number; tasks: { id: string; goal: string; check: string }[] }
export interface Receipt {
  arm: string; task: string; completed: boolean; elapsedMs: number;
  tokens: number | null; evidence: string;
  resultOnPage?: boolean;
  unmeasuredReason?: string; model?: string; fallbackFrom?: string;
}
export interface BenchmarkInput {
  source: 'live' | 'synthetic';
  // Identifies fixture revision, prompt set, budget, product versions and model configuration.
  context: string;
  receipts: Receipt[];
}
export function benchmarkPolicy(): Policy {
  const p = parse(readFileSync(new URL('../graphs/policies/browser-parity-bench.yaml', import.meta.url), 'utf8')) as Policy;
  if (p.schema !== 1 || !Array.isArray(p.arms) || !p.arms.length || !Array.isArray(p.tasks) || !p.tasks.length
    || new Set(p.arms).size !== p.arms.length || new Set(p.tasks.map(t => t.id)).size !== p.tasks.length
    || !p.arms.every(text) || !p.tasks.every(t => text(t.id) && text(t.goal) && text(t.check))
    || !Number.isFinite(p.timeoutMs)) throw new Error('Invalid benchmark policy');
  // Operational timeout must remain positive and representable by browser timers.
  return { ...p, timeoutMs: Math.min(2 ** 31 - 1, Math.max(1, Math.trunc(p.timeoutMs))) };
}
const text = (s: unknown): s is string => typeof s === 'string' && s.trim().length > 0;
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');
const measured = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;

/** Public report entry: receipts are observations, never inferred from missing rows. */
export function browserParityReport(input: BenchmarkInput): string {
  const p = benchmarkPolicy();
  if (!input || !['live', 'synthetic'].includes(input.source) || !text(input.context) || !Array.isArray(input.receipts)) {
    throw new Error('Expected source, context and receipts');
  }
  const receipts = new Map<string, Receipt>();
  for (const r of input.receipts) {
    if (!r || !p.arms.includes(r.arm) || !p.tasks.some(t => t.id === r.task)
      || typeof r.completed !== 'boolean' || !measured(r.elapsedMs)
      || (r.tokens !== null && !measured(r.tokens)) || !text(r.evidence)
      || (r.resultOnPage !== undefined && typeof r.resultOnPage !== 'boolean')
      || (r.unmeasuredReason !== undefined && !text(r.unmeasuredReason))
      || (r.model !== undefined && !text(r.model))
      || (r.fallbackFrom !== undefined && (!text(r.fallbackFrom) || !text(r.model) || r.fallbackFrom === r.model))) {
      throw new Error('Invalid benchmark receipt');
    }
    const key = JSON.stringify([r.arm, r.task]);
    if (receipts.has(key)) throw new Error(`Duplicate receipt: ${key}`);
    receipts.set(key, r);
  }
  const passed = (r: Receipt) => r.unmeasuredReason === undefined && r.completed && r.resultOnPage !== false && r.elapsedMs <= p.timeoutMs;
  const formatCell = (r: Receipt | undefined) => {
    if (!r) return 'not measured (no receipt)';
    if (r.unmeasuredReason !== undefined) return `not measured (${cell(r.unmeasuredReason)})`;
    const modelNote = r.model
      ? `; model ${cell(r.model)}${r.fallbackFrom ? ` (fallback from ${cell(r.fallbackFrom)})` : ''}`
      : '';
    return `${passed(r) ? '100%' : '0%'}; ${r.elapsedMs}; ${r.tokens ?? 'unknown'}${modelNote}`;
  };
  const lines = [
    '# Browser parity benchmark', '',
    `Source: ${input.source}. Context: ${cell(input.context)}.`,
    `Deadline: ${p.timeoutMs} ms. Each cell: completion (one trial); elapsed ms; total tokens.`,
    'Unmeasured means no receipt; unknown tokens are not zero. Synthetic results are not product performance.', '',
    `| Task | Goal / final-state check | ${p.arms.map(cell).join(' | ')} |`,
    `| --- | --- | ${p.arms.map(() => '---').join(' | ')} |`,
  ];
  for (const t of p.tasks) {
    const values = p.arms.map(arm => formatCell(receipts.get(JSON.stringify([arm, t.id]))));
    lines.push(`| ${cell(t.id)} | ${cell(t.goal)} / ${cell(t.check)} | ${values.join(' | ')} |`);
  }
  lines.push('');
  for (const arm of p.arms) {
    const rows = input.receipts.filter(r => r.arm === arm);
    const measuredRows = rows.filter(r => r.unmeasuredReason === undefined);
    const rate = measuredRows.length === p.tasks.length
      ? `${100 * measuredRows.filter(passed).length / p.tasks.length}%`
      : 'unmeasured (incomplete cohort)';
    lines.push(`${cell(arm)}: completion ${rate}; coverage ${measuredRows.length}/${p.tasks.length}.`);
  }
  lines.push('', 'Evidence (one receipt per arm/task):');
  for (const r of input.receipts) {
    const tags = [
      ...(r.unmeasuredReason !== undefined ? [`unmeasured: ${cell(r.unmeasuredReason)}`] : []),
      ...(r.model ? [`model: ${cell(r.model)}${r.fallbackFrom ? ` (fallback from ${cell(r.fallbackFrom)})` : ''}`] : []),
    ];
    lines.push(`- ${cell(r.arm)}/${cell(r.task)}: ${cell(r.evidence)}${tags.length ? ` [${tags.join('; ')}]` : ''}`);
  }
  return lines.join('\n') + '\n';
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length !== 1) throw new Error('Usage: bun scripts/browser-parity-bench.ts <receipts.json>');
  console.log(browserParityReport(JSON.parse(readFileSync(args[0]!, 'utf8'))));
}
