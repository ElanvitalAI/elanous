import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerCellCommands } from '../../../kit/cell-door/index.js';
import { runPregateLightJob } from '../../../kit/gate-desk/live.js';
import type { Job } from '../../../kit/gate-desk/index.js';
import type { SimWorldScenario } from '../types.js';
import { fileSlotPorts, loadTscRadiusPolicy } from '../../../kit/tsc-radius/live.js';
import { withTypeCheckSlot } from '../../simkit/type-check-slot.js';
import { runSimKit } from '../../simkit/run.js';
import { simWorldScenarios as slotLifecycle } from '../gate/type-check-slot-lifecycle.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-2D227344-19086-1-REST-W4',
  title: 'A refused type-check slot says why it was not measured',
  async run(ctx) {
    const lifecycle = await slotLifecycle[0]!.run(ctx);
    if (!lifecycle.ok) return { ok: false, diff: `existing slot lifecycle regressed: ${lifecycle.diff}` };
    const head = 'c'.repeat(40);
    const job: Job = { schema: 1, key: 'scene-slot', kind: 'pregate-light', by: 'test', params: { pr: '1', head }, status: 'running', attempt: 1, submittedAt: '', queuedAt: '', updatedAt: '', host: 'fake-host' };
    const run = (raw: string) => {
      const payload = { head, grade: 'L2', focused: [], steps: [{ name: 'changed-tsc', exit: 1 }], failure: 'changed-tsc', changedTscRaw: raw };
      return runPregateLightJob(job, { stateRoot: join(ctx.universeRoot, 'state'), seatState: join(ctx.universeRoot, 'seat'), timeoutMs: Infinity, ratchet: null,
        ensureCommit: () => ({ ok: true }), runRemote: () => ({ kind: 'done', rc: 1, stdout: `__GATE_DESK_PREGATE_BEGIN__\n${JSON.stringify(payload)}\n__GATE_DESK_PREGATE_END__`, stderr: '' }) });
    };
    const refused = run('TSC_SLOT refused kind=affected owner=seed reason=no-free-slot why="ledger full" waited=600s');
    if (!('failed' in refused) || refused.failed !== true || refused.rc !== null || !refused.why?.includes('not measured: no room for a type check')) return { ok: false, diff: `slot refusal was not explicitly unmeasured: ${JSON.stringify(refused)}` };
    const diagnostic = run('file.ts(1,1): error TS2322: bad type');
    if ('busy' in diagnostic || diagnostic.failed === true || diagnostic.rc !== 1) return { ok: false, diff: `real type error was not red: ${JSON.stringify(diagnostic)}` };
    // source: src/ux-sim/sim-world/gate/type-check-slot-lifecycle.ts (short bounded synthetic wait)
    const slotPolicy = { ...loadTscRadiusPolicy().slots, dir: join(ctx.universeRoot, 'slot-ledger'), pollSec: 0.01 };
    const ports = fileSlotPorts(slotPolicy, () => {}, true);
    ports.memory = () => ({ totalGb: 64, availableGb: 64 });
    ports.cores = () => 8;
    const gate = { policy: slotPolicy, ports, waitMs: 20 };
    // Only a scene whose row says that it checks types takes a place.
    const packRoot = join(ctx.universeRoot, 'packs-of-the-scene');
    mkdirSync(join(packRoot, 'packs', 'supervisors'), { recursive: true });
    writeFileSync(join(packRoot, 'packs', 'supervisors', 'types.yaml'), JSON.stringify({ schema: 1, world: 'supervisors',
      scenarios: [{ id: 'CASE-REPAIR-2D227344-19086-1-REST-W4', module: 'src/ux-sim/sim-world/supervisors/case-repair-2d227344-19086-1-rest-w4.ts', typeCheck: true }] }));
    let ran = false;
    const held = await withTypeCheckSlot(async () => runSimKit({
      ref: 'supervisors/CASE-REPAIR-2D227344-19086-1-REST-W4', seeds: [1], cell: 'CASE-REPAIR-2D227344-19086-1-REST-W4',
      parent: join(ctx.universeRoot, 'nested'), isolate: 'inline', sourceHead: null, typeCheckSlot: gate, packRoot,
      runWorlds: async () => { ran = true; throw new Error('denied seed must not execute'); },
    }), { ...gate, owner: 'occupied' });
    if (held.status !== 'measured') return { ok: false, diff: 'holder did not acquire slot' };
    const receipt = held.value.receipt;
    const row = receipt.runs[0];
    if (ran || receipt.runs.length !== 1 || row?.status !== 'not-measured' || row.ok !== false || row.firstDiff !== 'not measured: no room for a type check') return { ok: false, diff: `seed was not explicitly unmeasured: ${JSON.stringify(receipt)}` };
    if (receipt.verdict !== 'not-measured' || receipt.totals.pass !== 0 || receipt.totals.failures !== 0 || receipt.e4 !== null) return { ok: false, diff: `unmeasured seed was classified as green or red: ${JSON.stringify(receipt)}` };
    const output: string[] = [];
    const originalLog = console.log;
    const originalExit = process.exitCode;
    try {
      console.log = (...args: unknown[]) => { output.push(args.join(' ')); };
      process.exitCode = 0;
      const cli = new Command().exitOverride();
      registerCellCommands(cli, { runSimKit: async () => held.value });
      await cli.parseAsync(['node', 'eln', 'cell', 'contract-scenes', '--run', 'TEST·supervisors/TEST', '--json']);
      const result = JSON.parse(output.at(-1) ?? 'null');
      if (process.exitCode !== 2 || result?.code !== 2 || result?.green?.length !== 0 || result?.red?.length !== 0 || result?.unmeasured?.[0] !== 'TEST·supervisors/TEST') {
        return { ok: false, diff: `contract command did not preserve unmeasured: ${JSON.stringify(result)}` };
      }
    } finally {
      console.log = originalLog;
      process.exitCode = originalExit ?? 0;
    }
    const next = await withTypeCheckSlot(async () => 'released', { ...gate, owner: 'next' });
    if (next.status !== 'measured' || next.value !== 'released') return { ok: false, diff: 'released slot did not admit next check' };
    ctx.recorder.event('slot-refusal', { why: refused.why, diagnosticRc: diagnostic.rc, seedStatus: row.status });
    return { ok: true };
  },
}];
