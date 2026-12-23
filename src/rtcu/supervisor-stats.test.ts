import { expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { supervisorLedgerPath } from '../graph-runner/capability-providers/computer-use-supervisor.js';
import { recordMemory } from '../kit/immune/memory-ledger.js';
import { computeRtcuSupervisorStats, formatRtcuSupervisorStats } from './supervisor-stats.js';

test('deduplicates cardId across supervisor ledger and b-memory and includes t-memory falsePositives', () => {
  const root = mkdtempSync(join(tmpdir(), 'rtcu-sup-unit-'));
  try {
    mkdirSync(join(root, 'computer-use'), { recursive: true });
    const at = '2026-12-22T02:00:00.000Z';
    appendFileSync(supervisorLedgerPath(root), [
      JSON.stringify({ type: 'computer-use.attach', at, runId: 'r1', nodeId: 'n1', graphId: 'g', targetApp: 'App' }),
      JSON.stringify({ type: 'computer-use.clocks', at, runId: 'r1', nodeId: 'n1', graphId: 'g', targetApp: 'App', outcome: 'needs-human', clocks: {} }),
      JSON.stringify({ type: 'computer-use.stop', at, card: { kind: 'needs-human', cardId: 'card-1', stopKind: 'repeat-frame', suggestion: 'layer-up' } }),
      JSON.stringify({ type: 'computer-use.false-positive', at, cardId: 'card-1', runId: 'r1' }),
    ].join('\n') + '\n');
    recordMemory({ kind: 'b-memory', key: 'fp-card-1', at, body: { status: 'false-positive', cardId: 'card-1', signature: { zone: 'hand', antigen: 'computer-use-stop' } } }, root);
    recordMemory({ kind: 't-memory', key: 't-fp', at, body: { falsePositives: 1, signature: { zone: 'hand', antigen: 'computer-use-stop' } } }, root);

    const stats = computeRtcuSupervisorStats({ stateRoot: root, since: '2026-12-22T00:00:00Z' });
    expect(stats.runs).toBe(1);
    expect(stats.interventions).toBe(1);
    expect(stats.falsePositives).toBe(2);
    expect(stats.trueInterventions).toBe(0);
    expect(stats.falsePositiveRate).toBe(2);
    expect(formatRtcuSupervisorStats(stats)).toContain('Stops by kind: repeat-frame=1');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
