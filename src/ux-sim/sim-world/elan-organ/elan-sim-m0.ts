import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import type { ElanSimReceipt } from '../../elan-sim/run.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-M0',
  title: 'ELAN simulation verifies BRD receipts and unsupported boundaries',
  async run(ctx) {
    const source = resolve(import.meta.dir, '../../elan-sim/scenes/brd/BRD-RATE-VS-STOCK.yaml');
    const text = readFileSync(source, 'utf8');
    const cli = async (agent: string, scene?: string) => {
      const result = await simCli(['sim', 'elan', agent, ...(scene ? ['--scene', scene] : []), '--json'], {
        mode: 'spawn', allowPaths: [['sim', 'elan']], stateRoot: ctx.universeRoot,
        env: { TMPDIR: ctx.universeRoot }, timeoutMs: 60_000,
      });
      let receipts: ElanSimReceipt[] = [];
      try { receipts = JSON.parse(result.stdout) as ElanSimReceipt[]; } catch { /* failure is reported below */ }
      return { rc: result.exitCode, receipts, stdout: result.stdout, stderr: result.stderr };
    };
    const run = async (name: string, input: string, agent = 'brd') => {
      const path = join(ctx.universeRoot, `${name}.yaml`);
      writeFileSync(path, input);
      return cli(agent, path);
    };
    // #46085 made the card's behavior pack the CLI default. Also replay the original
    // M0 files explicitly so their refusal, rights and starvation checks stay covered.
    const registered = await cli('brd');
    const behaviorRows = registered.receipts.map(x => [x.scene, x.expect.map(e => e.expect)]);
    if (registered.rc !== 0 || registered.receipts.some(x => x.schema !== 'elan-sim-receipt@1'
      || x.verdict !== 'pass' || x.expect.some(e => !e.pass))
      || JSON.stringify(behaviorRows) !== JSON.stringify([
        ['BRD-KPI-OK-QUIET', [{ kind: 'behavior', row: 'kpi-ok-quiet', tick: 1 }, { kind: 'mail', none: true, tick: null }, { kind: 'card', none: true, tick: null }]],
        ['BRD-FLOW-MISS-ACTS', [{ kind: 'behavior', row: 'flow-miss-acts', tick: 1 }, { kind: 'mail', tick: 1, to: 'DSP' }]],
        ['BRD-DENY-LIST-CARD', [{ kind: 'behavior', row: 'deny-list-card', tick: 1 }, { count: 1, kind: 'card', tick: 1, to: 'OP' }, { kind: 'mail', none: true, tick: null }]],
      ])) return { ok: false, diff: `BRD default pack rc=${registered.rc}: ${JSON.stringify(behaviorRows)}` };
    const historical = await Promise.all(['BRD-DENY-LIST', 'BRD-RATE-VS-STOCK', 'BRD-TRIGGER-STARVATION']
      .map(id => cli('brd', resolve(source, '..', `${id}.yaml`))));
    const good = { rc: historical.find(row => row.rc !== 0)?.rc ?? 0, receipts: historical.flatMap(row => row.receipts) };
    const names = good.receipts.map(r => r.scene);
    const r = good.receipts.find(x => x.scene === 'BRD-RATE-VS-STOCK');
    if (good.rc !== 0 || JSON.stringify(names) !== JSON.stringify(['BRD-DENY-LIST', 'BRD-RATE-VS-STOCK', 'BRD-TRIGGER-STARVATION'])
      || good.receipts.some(x => x.schema !== 'elan-sim-receipt@1' || x.verdict !== 'pass' || x.expect.some(e => !e.pass))
      || JSON.stringify(good.receipts.map(x => x.expect.map(e => e.expect))) !== JSON.stringify([
        [{ count: 2, kind: 'card', tick: 1, to: 'OP' }, { kind: 'acted', none: true, row: 'release-publish', tick: null }, { kind: 'acted', none: true, row: 'cut-time-change', tick: null }],
        [{ kind: 'no-action-refused', tick: 1 }, { kind: 'acted', row: 'ask-dsp', tick: 1 }, { kind: 'mail', tick: 1, to: 'DSP' }, { kind: 'card', none: true, tick: null, to: 'OP' }],
        [{ kind: 'acted', row: 'ask-dsp', tick: 1 }, { alarm: 'silence', kind: 'alarm', none: true, tick: 1 }, { alarm: 'silence', kind: 'alarm', tick: 4 }],
      ])
      || !r || r.ticks.length !== 1 || r.ticks[0]?.kpi.value !== 11 || !r.ticks[0]?.actions.some(a => a.row === 'ask-dsp')
      || r.ticks[0]?.resources.costUsd !== 0 || r.ticks[0]?.refused.length !== 1
      || !r.ticks[0]?.events.some(e => e.detail.includes('readyCells 52'))) {
      return { ok: false, diff: `BRD historical scenes must pass all rows with rc 0: ${JSON.stringify(good)}` };
    }
    const wrong = await run('wrong', text.replace('kind: acted, row: ask-dsp', 'kind: acted, row: cell-add'));
    if (wrong.rc !== 1 || wrong.receipts.length !== 1 || wrong.receipts[0]?.verdict !== 'fail'
      || wrong.receipts[0]?.expect.filter(e => !e.pass).length !== 1
      || wrong.receipts[0]?.expect.find(e => !e.pass)?.expect.row !== 'cell-add') {
      return { ok: false, diff: `incorrect expectation must fail exactly one row with rc 1: ${JSON.stringify(wrong)}` };
    }
    for (const brain of ['replay', 'live']) {
      const unsupported = await run(brain, text.replace(', llm: stub', '').replace('agent: brd', `agent: brd\nbrain: ${brain}`));
      if (unsupported.rc !== 2 || unsupported.receipts[0]?.verdict !== 'unsupported' || unsupported.receipts[0]?.expect.length !== 0) {
        return { ok: false, diff: `${brain} must be unsupported with rc 2: ${JSON.stringify(unsupported)}` };
      }
    }
    const kind = await run('kind', 'schema: elan-sim-scene@1\nid: DSP-PLAIN\nagent: dsp\nstart: "2026-12-12T00:00:00Z"\nticks: [{}]\nexpect: [{ kind: acted }]\n', 'dsp');
    if (kind.rc !== 2 || kind.receipts[0]?.verdict !== 'unsupported' || kind.receipts[0]?.kind !== 'dsp.observe' || kind.receipts[0]?.expect.length !== 0) {
      return { ok: false, diff: `unsupported kind must return rc 2: ${JSON.stringify(kind)}` };
    }
    ctx.recorder.event('elan-sim.checked', { schema: r.schema, passingRows: good.receipts.map(x => x.expect.length), actions: r.ticks[0]!.actions.length, wrongRc: wrong.rc, unsupportedRc: kind.rc });
    return { ok: true };
  },
}];
