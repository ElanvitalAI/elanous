import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { RIGHT_VIEWS } from '../../../els/right-views/index.js';
import { createSimView } from '../../../els/right-views/sim.js';
import { defaultEngineExec } from '../../../els/ui-doors/elan-sim.js';
import { cellWidth } from '../../../els/ui-primitives.js';
import { loadElanSimPolicy, REPO_ROOT } from '../../elan-sim/policy.js';
import type { ElanSimReceipt } from '../../elan-sim/run.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-ELS-SURFACE',
  title: 'Run Elan scenes from the els Sim tab in a test universe',
  async run(ctx) {
    const root = ctx.universeRoot;
    const scenes = join(root, 'fixtures', 'brd');
    const name = 'BRD-TRIGGER-STARVATION';
    const file = join(scenes, `${name}.yaml`);
    const input = readFileSync(join(REPO_ROOT, 'src/ux-sim/elan-sim/scenes/brd', `${name}.yaml`), 'utf8');
    mkdirSync(scenes, { recursive: true });
    writeFileSync(file, input);
    writeFileSync(join(scenes, 'A-invalid.yaml'), 'schema: [\n');
    writeFileSync(join(scenes, 'B-red.yaml'), input.replace('row: ask-dsp', 'row: cell-add'));

    const policy = loadElanSimPolicy(join(REPO_ROOT, 'graphs/policies/elan-sim.yaml'));
    const calls: Array<{ args: readonly string[]; stateDir: string; code: number }> = [];
    const view = createSimView({ changed: () => undefined, home: root }, {
      workRoot: root,
      policy: { ...policy, scenesRoot: relative(REPO_ROOT, join(root, 'fixtures')) },
      async exec(args, opts) {
        const result = await defaultEngineExec(args, opts);
        calls.push({ args, stateDir: opts.stateDir, code: result.code });
        return result;
      },
    });
    const paint = () => view.render({ w: 80, h: 44 }, true).join('\n');
    const fail = (diff: string) => ({ ok: false as const, diff });
    const keys = (...bytes: string[]) => bytes.every(key => view.key(key) === 'consumed');

    try {
      if (!RIGHT_VIEWS.some(v => v.id === 'sim') || !paint().includes('┌ 엘란 ') ||
          view.host.state().templateId !== 'elan-sim@1' || !keys('\r', '\t', 'j', 'j', '\r') ||
          !paint().includes('대기 · brd/BRD-TRIGGER-STARVATION')) return fail('C1: YAML Elan and scene selection failed');
      if (view.host.emitAs('human-key', 'sim.erase-ops').ok || view.host.emitAs('llm', 'decide').ok ||
          view.host.emitAs('mcp', 'decide').ok || !view.host.emitAs('human-key', 'decide').ok ||
          !keys('z', '!', 'x') || calls.length !== 0) return fail('C2: key or emit authorization escaped the Sim tab');

      if (!keys('p', 'r') || !paint().includes('실행 중')) return fail('C1: run did not start on the YAML screen');
      await view.door.settled();
      const expectedArgs = [`--test=${join(root, 'state')}`, '--config-dir', join(root, 'config'), 'sim', 'elan', 'brd', '--scene', file, '--json'];
      const call = calls[0];
      if (!call || JSON.stringify(call.args) !== JSON.stringify(expectedArgs) ||
          call.stateDir !== join(root, 'state') || call.code !== 0) return fail('C2: BRD engine did not pass in the isolated test universe');
      if (view.door.state().revealed !== 0 || !keys('.', '.') ||
          !paint().includes('틱 2/4 · 멈춤') || paint().includes('┌ 결과 ')) return fail('C3: paused run did not reveal exactly two ticks');
      const shown = view.door.values()['run:elan-sim/ticks'] as { rows: Array<{ 틱: number; 행동: string }> };
      const prefix = await defaultEngineExec([...expectedArgs, '--ticks', '2'], {
        cwd: REPO_ROOT, env: { TMPDIR: root }, stateDir: join(root, 'state'),
      });
      const [receipt] = JSON.parse(prefix.stdout) as ElanSimReceipt[];
      const expectedTicks = JSON.stringify([[1, 'ask-dsp,ask-dsp'], [2, '(안 깸)']]);
      // The prefix exits 1 because the scene still expects the tick-4 alarm.
      if (JSON.stringify(shown.rows.map(row => [row.틱, row.행동])) !== expectedTicks ||
          prefix.code !== 1 ||
          JSON.stringify(receipt?.ticks.map(row => [row.tick, row.woke ? row.actions.map(a => a.row).join(',') : '(안 깸)'])) !== expectedTicks) {
        return fail(`C3: BRD prefix differs: rc ${prefix.code}, table ${JSON.stringify(shown.rows)}, receipt ${JSON.stringify(receipt?.ticks.map(row => [row.tick, row.woke, row.actions.map(a => a.row)]))}`);
      }

      keys('p');
      const screen = paint();
      for (const literal of ['┌ 틱 진행 ', 'ask-dsp', '┌ 연합 경보 ', '[!침묵 1]', '┌ 우편 흐름 ', 'DSP ×2',
        '┌ 결과 ', '[+PASS]', '영수: receipts/brd/BRD-TRIGGER-STARVATION.json']) {
        if (!screen.includes(literal)) return fail(`C1/U1: Sim screen missing ${literal}\n${screen}`);
      }
      const saved = JSON.parse(readFileSync(join(root, 'receipts', 'brd', `${name}.json`), 'utf8')) as ElanSimReceipt;
      if (saved.verdict !== 'pass' || saved.schema !== 'elan-sim-receipt@1' || saved.ticks.length !== 4) {
        return fail('U1: expected a four-tick PASS receipt under the test universe');
      }
      for (const w of [30, 80]) {
        const rows = view.render({ w, h: 44 }, true);
        if (rows.length !== 44 || rows.some(row => cellWidth(row) !== w)) return fail(`E2: invalid frame dimensions at width ${w}`);
      }

      keys('k', '\r', 'r');
      await view.door.settled();
      if (calls[1]?.code !== 1 || !paint().includes('[!RED]')) return fail('C1: failed scene did not render RED');
      keys('k', '\r', 'r');
      await view.door.settled();
      const invalid = paint();
      if (calls[2]?.code !== 2 || !invalid.includes('[Unsupported]') ||
          !invalid.includes('A-invalid.yaml') || invalid.includes('[+PASS]')) {
        return fail(`E1: malformed YAML did not render Unsupported with its reason\n${invalid}`);
      }
      ctx.recorder.event('els.sim.checked', { templateId: view.host.state().templateId, scene: name, ticks: saved.ticks.length, verdict: saved.verdict, codes: calls.map(c => c.code) });
      return { ok: true };
    } finally {
      view.dispose?.();
    }
  },
}];
