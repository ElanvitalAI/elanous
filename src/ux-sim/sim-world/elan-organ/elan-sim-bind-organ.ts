import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultScenes, runElanSimScene, type ElanSimReceipt } from '../../elan-sim/run.js';
import { parseElanSimScene } from '../../elan-sim/scene.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-BIND-ORGAN',
  title: 'Organ receipts track recruitment, aggregation and dissolution',
  async run(ctx) {
    const file = defaultScenes('organ:event-prep')[0];
    if (!file) return { ok: false, diff: 'Missing default event-prep scene' };
    const { scene, errors } = parseElanSimScene(readFileSync(file, 'utf8'));
    if (!scene || scene.agent !== 'organ:event-prep') return { ok: false, diff: errors.join(', ') || 'Wrong organ' };
    const opts = { universeRoot: ctx.universeRoot };
    const receipt = await runElanSimScene(scene, opts);
    ctx.recorder.event('organ.receipt', { receipt });
    const stages = receipt.ticks.map(t => t.events[0]?.row);
    const lifecycle = stages.filter(s => ['member.joined', 'node.done', 'aggregate', 'organ.dissolved', 'memory.saved'].includes(s ?? ''));
    if (receipt.verdict !== 'pass' || receipt.kind !== 'organTick'
      || lifecycle.join(',') !== 'member.joined,member.joined,member.joined,member.joined,node.done,node.done,node.done,aggregate,organ.dissolved,memory.saved'
      || receipt.ticks[stages.indexOf('aggregate')]?.events[0]?.detail !== 'Collected 3 parts for Proposal package.'
      || receipt.ticks[stages.indexOf('memory.saved')]?.kpi.value !== 3) {
      return { ok: false, diff: receipt.reason ?? 'Expected three completed units, one checked package and one dissolution memory' };
    }
    const empty = await runElanSimScene({ ...scene, world: { ...scene.world, members: {} }, expect: [
      { tick: null, kind: 'refused', row: 'needs-human', count: 1 },
      { tick: null, kind: 'acted', row: 'node.started', none: true },
      { tick: null, kind: 'acted', row: 'memory.saved', none: true },
    ] }, opts);
    ctx.recorder.event('organ.empty', { receipt: empty });
    if (empty.verdict !== 'pass') return { ok: false, diff: empty.reason ?? 'No members must request human help once' };

    const cliOpts = { mode: 'spawn' as const, allowPaths: [['sim', 'elan']] as const, stateRoot: ctx.universeRoot, env: { TMPDIR: ctx.universeRoot }, timeoutMs: 120_000 };
    const cli = await simCli(['sim', 'elan', 'organ:event-prep', '--scene', 'ELAN-SIM-BIND-ORGAN', '--json'], cliOpts);
    let cliReceipts: ElanSimReceipt[] = [];
    try { cliReceipts = JSON.parse(cli.stdout) as ElanSimReceipt[]; } catch { /* handled below */ }
    const cliReceipt = cliReceipts[0];
    const cliStages = cliReceipt?.ticks.map(t => t.events[0]?.row) ?? [];
    const cliLifecycle = cliStages.filter(s => ['member.joined', 'node.done', 'aggregate', 'organ.dissolved', 'memory.saved'].includes(s ?? ''));
    if (cli.exitCode !== 0 || cliReceipts.length !== 1 || cliReceipt?.scene !== 'ELAN-SIM-BIND-ORGAN'
      || cliReceipt.kind !== 'organTick' || cliReceipt.verdict !== 'pass'
      || cliLifecycle.join(',') !== 'member.joined,member.joined,member.joined,member.joined,node.done,node.done,node.done,aggregate,organ.dissolved,memory.saved'
      || cliReceipt.ticks[cliStages.indexOf('aggregate')]?.events[0]?.detail !== 'Collected 3 parts for Proposal package.'
      || cliReceipt.ticks[cliStages.indexOf('memory.saved')]?.kpi.value !== 3) {
      return {
        ok: false,
        diff: `Expected sim elan organ:event-prep --scene ELAN-SIM-BIND-ORGAN exit 0, kind organTick, verdict pass, unitsDone 3; observed exitCode=${cli.exitCode} verdict=${cliReceipt?.verdict ?? 'none'} kind=${cliReceipt?.kind ?? 'none'} unitsDone=${cliReceipt?.ticks[cliStages.indexOf('memory.saved')]?.kpi.value ?? 'none'} reason=${cliReceipt?.reason ?? (cli.stderr || cli.stdout).slice(0, 300)}`,
      };
    }

    const emptyDir = mkdtempSync(join(ctx.universeRoot, 'organ-empty-cli-'));
    const emptyFile = join(emptyDir, 'empty-organ.yaml');
    try {
      const emptyYaml = readFileSync(file, 'utf8')
        .replace(/members:\n[\s\S]*?\n  sign_off:/, 'members: {}\n  sign_off:')
        .replace(/expect:\n[\s\S]*$/, 'expect:\n  - { kind: refused, row: needs-human, count: 1 }\n  - { kind: acted, row: node.started, none: true }\n  - { kind: acted, row: memory.saved, none: true }\n');
      writeFileSync(emptyFile, emptyYaml);
      const emptyCli = await simCli(['sim', 'elan', 'organ:event-prep', '--scene', emptyFile, '--json'], cliOpts);
      let emptyReceipts: ElanSimReceipt[] = [];
      try { emptyReceipts = JSON.parse(emptyCli.stdout) as ElanSimReceipt[]; } catch { /* handled below */ }
      const emptyCliReceipt = emptyReceipts[0];
      if (emptyCli.exitCode !== 0 || emptyReceipts.length !== 1 || emptyCliReceipt?.kind !== 'organTick' || emptyCliReceipt.verdict !== 'pass') {
        return {
          ok: false,
          diff: `Expected sim elan empty-members scene exit 0, kind organTick, verdict pass (needs-human once); observed exitCode=${emptyCli.exitCode} verdict=${emptyCliReceipt?.verdict ?? 'none'} kind=${emptyCliReceipt?.kind ?? 'none'} reason=${emptyCliReceipt?.reason ?? (emptyCli.stderr || emptyCli.stdout).slice(0, 300)}`,
        };
      }
    } finally { rmSync(emptyDir, { recursive: true, force: true }); }

    return { ok: true };
  },
}];
