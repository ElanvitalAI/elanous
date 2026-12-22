import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runFedKpiCli } from '../../../fed-state/fed-cli.js';
import type { SimWorldScenario } from '../types.js';

const H = 3_600_000;

function row(id: string | null, level: string, body: string, memoryGb: number, diskGb: number, now: number) {
  return JSON.stringify({
    id, level, body, startedAt: now - H, endedAt: now, memoryGb, diskGb,
  });
}

/** Synthetic capsule ledger + accepted-output facts, then the real `eln fed kpi` entry. */
async function fedLine(root: string, ledger: string, outputs: number): Promise<string> {
  mkdirSync(join(root, 'capsule-ws'), { recursive: true });
  mkdirSync(join(root, 'fed-state'), { recursive: true });
  writeFileSync(join(root, 'capsule-ws', 'ledger.jsonl'), ledger.endsWith('\n') ? ledger : `${ledger}\n`);
  const facts = Array.from({ length: outputs }, (_, i) =>
    JSON.stringify({ ts: new Date().toISOString(), type: i % 2 === 0 ? 'land' : 'receipt', state: 'green', ref: `s${i}` }));
  writeFileSync(join(root, 'fed-state', 'facts.jsonl'), facts.length ? `${facts.join('\n')}\n` : '');
  const previous = process.env.ELANOUS_STATE_DIR;
  const log = console.log;
  const lines: string[] = [];
  console.log = (output: unknown) => {
    for (const line of String(output).split('\n')) if (line.startsWith('output/GB·h:')) lines.push(line);
  };
  try {
    process.env.ELANOUS_STATE_DIR = root;
    const code = await runFedKpiCli({ window: '1h' }, { observeIdle: async () => null });
    if (code !== 0 || lines.length !== 1) throw new Error(JSON.stringify({ code, lines }));
    return lines[0]!;
  } finally {
    console.log = log;
    if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previous;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-SUBAGENT-KPI-OUTPUT-PER-GBH-PROOF',
    title: 'fed kpi shows usable output per memory and disk GB·h by level and body',
    async run(ctx) {
      const now = Date.now();
      const root = join(ctx.universeRoot, 'gbh');
      const ledger = [
        row('a', 'L0', 'subagent', 0.16, 0, now),
        row('b', 'L2b', 'subagent', 0.5, 0.04, now),
        row('c', 'L3', 'child-harness', 2, 3, now),
      ].join('\n');
      const line = await fedLine(root, ledger, 2);
      ctx.recorder.event('fed.kpi.output-per-gbh', { line });
      if (!line.includes('L0/subagent') || !line.includes('L2b/subagent') || !line.includes('L3/child-harness')) {
        throw new Error(line);
      }
      if (!line.includes('output=2')) throw new Error(line);
      return { ok: true };
    },
  },
  {
    id: 'GOAL-SUBAGENT-KPI-OUTPUT-PER-GBH-NO-OUTPUT',
    title: 'no accepted output in the window is 0 with a note',
    async run(ctx) {
      const now = Date.now();
      const root = join(ctx.universeRoot, 'gbh-empty');
      const line = await fedLine(root, row('a', 'L1', 'subagent', 0.2, 0.01, now), 0);
      ctx.recorder.event('fed.kpi.output-per-gbh', { line });
      if (!line.includes('output=0') || !line.includes('note: no output in window')) throw new Error(line);
      return { ok: true };
    },
  },
  {
    id: 'GOAL-SUBAGENT-KPI-OUTPUT-PER-GBH-EXCLUDED',
    title: 'a capsule row missing its id is excluded and not charged',
    async run(ctx) {
      const now = Date.now();
      const root = join(ctx.universeRoot, 'gbh-excluded');
      const ledger = [
        row(null, 'L2a', 'subagent', 9, 9, now),
        row('ok', 'L0', 'subagent', 0.1, 0, now),
      ].join('\n');
      const line = await fedLine(root, ledger, 1);
      ctx.recorder.event('fed.kpi.output-per-gbh', { line });
      if (!line.includes('excluded=1')) throw new Error(line);
      if (line.includes('L2a/subagent')) throw new Error(line);
      return { ok: true };
    },
  },
];
