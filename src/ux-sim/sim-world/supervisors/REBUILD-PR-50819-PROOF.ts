import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { computeRtcuSupervisorStats } from '../../../rtcu/supervisor-stats.js';
import { ledgerPath } from '../../../kit/immune/memory-ledger.js';
import { replayLandingAttribution } from './LAND-ATTRIBUTION-TRAILER.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-50819-PROOF',
  title: 'Read-only immune metrics and landing attribution retain their boundaries',
  async run(ctx) {
    const state = join(ctx.universeRoot, 'metrics');
    const ledger = ledgerPath(state);
    mkdirSync(dirname(ledger), { recursive: true });
    const at = '2026-12-22T02:00:00.000Z';
    const row = { kind: 'b-memory', key: 'fixture', at, body: { status: 'false-positive', cardId: 'c1', signature: { zone: 'hand', antigen: 'computer-use-stop' } } };
    const before = JSON.stringify(row) + '\n';
    writeFileSync(ledger, before);
    const stats = computeRtcuSupervisorStats({ stateRoot: state });
    if (stats.falsePositives !== 1 || readFileSync(ledger, 'utf8') !== before) {
      return simWorldFailure(`Expected falsePositives=1 and unchanged ledger; observed falsePositives=${stats.falsePositives}, ledger=${readFileSync(ledger, 'utf8')}`, 'metrics did not read the fixture without changing the ledger');
    }
    const { commands, summary, table, emptyTable, unavailableTable } = replayLandingAttribution(join(ctx.universeRoot, 'landing'), ctx.seed);
    const bodies = commands.map(args => args[args.indexOf('--body') + 1] ?? '');
    if (summary.total !== 3 || bodies.length !== 2 || !bodies[0]?.includes('Land-Path: direct') || !bodies[1]?.includes('Land-Path: train')
      || !table.includes('| hand | direct | 1 | 30.0 min |') || !table.includes('| harness-ta | train | 1 | 30.0 min |')
      || !table.includes('| unidentified | Unmeasured | 1 | Unmeasured |')
      || emptyTable.includes('Landing contributions: Unmeasured') || !unavailableTable.includes('Landing contributions: Unmeasured')) {
      return simWorldFailure(`Expected 3 landings, direct/train trailers and measured/unmeasured table boundaries; observed ${JSON.stringify({ total: summary.total, bodies, table, emptyTable, unavailableTable })}`, 'landing attribution boundaries changed');
    }
    ctx.recorder.event('rebuild-pr-50819', { falsePositives: stats.falsePositives, landings: summary.total });
    return { ok: true };
  },
}];
