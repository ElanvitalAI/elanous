import { join } from 'node:path';
import { fileWaveIo, newWave, readUpdateAllWaveHistory } from '../../../els/update-all-wave.js';
import { runUpdateAllStep, type UpdateAllGraphPorts } from '../../../els/update-all-graph.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const first = '2026-12-07T00:00:00.000Z';
const second = '2026-12-07T01:00:00.000Z';
const rows = [
  { tab: 'one', seat: 'OP', result: 'failed' as const, detail: '', cause: 'baton-timeout' },
  { tab: 'two', seat: 'TC', result: 'failed' as const, detail: '', cause: 'baton-timeout' },
  { tab: 'three', seat: 'MK', result: 'failed' as const, detail: '', cause: 'other' },
];

async function exercise(root: string, kind: 'history' | 'progress' | 'event'): Promise<SimWorldScenarioOutcome> {
  const io = fileWaveIo(root);
  const wave = newWave(new Date(first), 'cli');
  wave.rows = rows;
  wave.rc = 1;
  wave.reason = 'operator-seat-required';
  io.write(wave);
  wave.phase = 'waiting';
  io.write(wave);
  const inProgress = readUpdateAllWaveHistory(root, 10).length;
  if (kind === 'progress') return inProgress === 0 ? { ok: true } : { ok: false, diff: `in-progress count ${inProgress}` };
  let secondWaveId: string | undefined;
  if (kind === 'event') {
    const ports: UpdateAllGraphPorts = {
      wave: io, now: () => new Date(second), runId: 'sim', input: {}, liveActor: () => null,
      rail: { open: () => ({ ok: true, id: 'sim' }), close: () => {} },
      deps: () => { throw new Error('report must not call deps'); }, incidents: null,
    };
    wave.phase = 'running'; wave.lock = { runId: 'sim', at: first }; io.write(wave);
    await runUpdateAllStep('report', ports);
    const next = newWave(new Date(second), 'cli'); secondWaveId = next.waveId; next.rows = rows; next.lock = { runId: 'sim', at: second }; io.write(next);
    await runUpdateAllStep('report', ports);
  } else {
    wave.phase = 'failed'; io.write(wave); fileWaveIo(root).write(wave);
    io.write(newWave(new Date(second), 'cli'));
  }
  const history = readUpdateAllWaveHistory(root, 10);
  const actual = history.map(({ waveId, startedAt, rc, reason, rows: resultRows, causeCounts }) => ({ waveId, startedAt, rc, reason, rows: resultRows, causeCounts }));
  const expectedFirst = { waveId: wave.waveId, startedAt: first, rc: 1, reason: 'operator-seat-required', rows: [
    { target: 'one', ok: false, cause: 'baton-timeout' }, { target: 'two', ok: false, cause: 'baton-timeout' },
    { target: 'three', ok: false, cause: 'other' },
  ], causeCounts: { 'baton-timeout': 2, other: 1 } };
  const expected = kind === 'event' ? [expectedFirst, { ...expectedFirst, waveId: secondWaveId, startedAt: second, reason: null }] : [expectedFirst];
  return inProgress === 0 && JSON.stringify(actual) === JSON.stringify(expected)
    ? { ok: true } : { ok: false, diff: JSON.stringify({ inProgress, actual, expected }) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'UPDATE-ALL-WAVE-HISTORY', title: 'Finished wave retains window causes', run: ({ universeRoot }) => exercise(join(universeRoot, 'history'), 'history') },
  { id: 'UPDATE-ALL-WAVE-IN-PROGRESS', title: 'Unfinished wave does not append', run: ({ universeRoot }) => exercise(join(universeRoot, 'progress'), 'progress') },
  { id: 'UPDATE-ALL-WAVE-EVENT', title: 'Two synthetic reports append two waves', run: ({ universeRoot }) => exercise(join(universeRoot, 'event'), 'event') },
];
