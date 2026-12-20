import { existsSync, mkdirSync, readFileSync, unwatchFile, watchFile, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { formLandRepairUnits } from '../../../kit/elan-organ/form-source.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { simCli } from '../../in-process-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-ORGAN-CAPTAIN-1',
  title: 'DSP delegates stale receipts even when local slots are free',
  async run(ctx) {
    const spec = loadOrgans(undefined, null, []).find(o => o.name === 'land-repair')?.spec;
    const captain = spec?.members.find(m => m.role === spec.captain.order[0]);
    const task = spec?.members.find(m => m.kind === 'task');
    if (spec?.level !== 'live' || captain?.agent !== 'dsp' || task?.template !== 'land-repair-task')
      return simWorldFailure('Missing live DSP repair captain', 'organ declaration');
    const head = 'abcdef0123456789abcdef0123456789abcdef01';
    const formed = await formLandRepairUnits(spec, new Date('2026-12-17T11:00:00Z'), {
      rows: () => [71, 72, 73, 74, 75].map(pr => ({
        pr, head, at: '2026-12-17T10:50:00Z', cls: 'stale-head', why: 'receipt on previous head',
        nextOwner: pr === 74 ? 'land-graph' : null,
      })),
      laneTouched: () => new Set(), tried: () => new Set(),
      greenReceipt: pr => pr === 75 ? 'same-head-green' : null,
      pr: async () => ({ state: 'OPEN', isDraft: false, headRefOid: head }),
    });
    if (!formed.form || formed.units.map(u => u.id).join() !== '71,72,73')
      return simWorldFailure(formed.reason, 'train-owned and green PRs must stay out');
    const unit = formed.units[0]!;
    const root = ctx.universeRoot;
    const fleetDir = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(fleetDir, { recursive: true });
    const ledger = join(fleetDir, 'ledger.json');
    const greenDir = join(root, 'PREGATE-GREEN');
    writeFileSync(join(root, 'elan-test-sim.json'), JSON.stringify({
      locations: { train: join(root, 'train.json'), gate: 'pregate@sim-host' },
      host: { hostname: 'sim-host', totalRamMb: 65536, freeRamMb: 65536, cpus: 16, load1: 0 },
      prReady: { '71': { state: 'OPEN', isDraft: false, headRefOid: head } }, greenDir,
    }));
    // Poll on the simulated clock’s event-loop turns. macOS can batch watch events past the simulated deadline.
    let routed = false;
    watchFile(ledger, { interval: 1 }, () => {
      if (routed || !existsSync(ledger)) return;
      const data = JSON.parse(readFileSync(ledger, 'utf8'));
      const row = data.goals['LAND-REPAIR-71'];
      if (row?.status !== 'routed' || row.kind !== 'land-repair' || row.repairHead !== 'abcdef012345' ||
          !row.why.includes('delegated by recipe stale-receipt') || !row.title.includes('refused stale-head:') || !row.contract) return;
      ctx.recorder.event('fleet-repair', { id: row.id, status: row.status, head: row.repairHead });
      routed = true;
      const lane = join(greenDir, '71-abcdef012345-sim-host');
      mkdirSync(lane, { recursive: true });
      writeFileSync(join(lane, 'receipt.json'), JSON.stringify({ pr: 71, head, steps: [{ name: 'focused', exit: 0 }] }));
      Object.assign(row, { status: 'done', pr: 71 });
      writeFileSync(ledger, JSON.stringify(data));
    });
    try {
      const result = await simCli(['--test', root, '--config-dir', root, 'elan', 'run', task.template,
        '--goal', unit.goal, '--item', unit.id, '--done-when', unit.doneWhen![0]!, '--json'],
        { stateRoot: root, configRoot: root, allowPaths: [['elan', 'run']] });
      if (!routed || result.exitCode !== 0)
        return simWorldFailure(`routed=${routed} ${result.stderr} ${result.stdout.slice(0, 400)}`, 'fleet delegation');
      return { ok: true };
    } finally { unwatchFile(ledger); }
  },
}];
