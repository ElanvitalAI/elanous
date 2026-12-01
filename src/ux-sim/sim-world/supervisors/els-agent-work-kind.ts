// SIM-WORLD supervisors · ELS-AGENT-WORK-KIND (0.4.8 P1 · TC)
// Proves the 8 fixed work kinds, strict structured-signal-only classification (zero command-string
// regex guessing), and unified `agents` row formatting (`status + workKind + name + cell`) across 5 seeds.
import {
  AGENT_WORK_KINDS,
  classifyAgentWorkKind,
  formatAgentWorkRow,
  WORK_KIND_META,
} from '../../../els/work-kind.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function sceneElsAgentWorkKind(
  ctx: SimWorldScenarioContext,
): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  if (AGENT_WORK_KINDS.length !== 8) {
    return fail('expected-8-work-kinds', { count: AGENT_WORK_KINDS.length });
  }

  const cases = [
    { signal: { claimKind: 'feature', seatRole: 'hand' }, expected: 'build' as const },
    { signal: { claimKind: 'qa', seatRole: 'hand' }, expected: 'test' as const },
    { signal: { claimKind: 'review', seatRole: 'reviewer' }, expected: 'review' as const },
    { signal: { claimKind: 'merge', seatRole: 'train-manager' }, expected: 'land' as const },
    { signal: { claimKind: 'release', seatRole: 'releaser' }, expected: 'release' as const },
    { signal: { claimKind: 'docs', seatRole: 'hand' }, expected: 'docs' as const },
    { signal: { claimKind: 'research', seatRole: 'researcher' }, expected: 'research' as const },
    { signal: { seatRole: 'coordinator' }, expected: 'coordinate' as const },
  ];

  const rows: string[] = [];
  for (const c of cases) {
    const got = classifyAgentWorkKind(c.signal);
    if (got !== c.expected) {
      return fail('work-kind-classification-mismatch', { signal: c.signal, got, expected: c.expected });
    }
    const row = formatAgentWorkRow({
      statusIcon: '🟢',
      workKind: got,
      name: `SEAT-${got.toUpperCase()}-${seed}`,
      currentCell: `CELL-${got.toUpperCase()}-${seed}`,
    });
    if (!row.includes(WORK_KIND_META[got].icon) || !row.includes(`CELL-${got.toUpperCase()}-${seed}`)) {
      return fail('agent-row-format-mismatch', { row, got });
    }
    rows.push(row);
  }

  // Raw command strings must NOT be guessed by regex
  if (classifyAgentWorkKind({ claimKind: `bun test --seed ${seed}` }) !== null) {
    return fail('command-string-guessing-forbidden', { seed });
  }

  ctx.recorder.event('sup:els-agent-work-kind', {
    seed,
    engine: ctx.engine,
    workKindsVerified: AGENT_WORK_KINDS.length,
    sampleRows: rows.slice(0, 3),
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'ELS-AGENT-WORK-KIND',
    title: 'ELS-AGENT-WORK-KIND: 8 fixed work kinds classified strictly from structured signals and formatted in agents rows across 5 seeds',
    run: sceneElsAgentWorkKind,
  },
];
