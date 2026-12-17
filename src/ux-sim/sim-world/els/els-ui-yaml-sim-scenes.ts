// ELS-UI-YAML-SIM-SCENES — first-party YAML screen and composite widgets.
import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readPwaSurfaceTemplate } from '../../../../apps/pwa/src/lib/ui-template-reader.js';
import { chooseFrame } from '../../../els/elements/element.js';
import { UiBindingHub } from '../../../els/ui-bind.js';
import { loadUiEffects } from '../../../els/ui-effects.js';
import { runUiLint } from '../../../els/ui-lint.js';
import { cellWidth } from '../../../els/ui-primitives.js';
import { createUiScreenHost, loadScreenSource, UI_SCREENS_DIR, type UiValues } from '../../../els/ui-screen-host.js';
import { readElsSurfaceTemplate } from '../../../els/ui-template-reader.js';
import type { SimWorldScenario } from '../types.js';

const HASH = 'fnv1a64:6cb29a63d7950ab9';
// SHA-256 of 36 right-trimmed rows joined by LF. Based on the supervisor's literal
// 80-column golden, widening borders and shifting thirds by 14/40, quarters by 10/30.
const snapshots = [
  [80, '6a36e9bc3ab5f1f262afdaacaf6009c2a66a889ef40b16306c4d527b0dcaa20b'],
  [120, '1eca89d5e93e6706c9d75bda4d87ec208e2944918f5d8d3667cdf0cc9ea15772'],
  [200, 'c1c2d69b44018abffe0fe4b5cc68dd3ef87f616ab85c90d5ec187028d9123621'],
] as const;

function digest(rows: readonly string[]) {
  return createHash('sha256').update(rows.map(row => row.trimEnd()).join('\n')).digest('hex');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELS-UI-YAML-SIM-SCENES',
  title: 'Verify YAML screens and composite widgets across seven axes',
  async run(ctx) {
    const fixture = join(import.meta.dir, '../supervisors/fixtures/elan-sim-screen-values.json');
    const snapshot: UiValues = JSON.parse(readFileSync(fixture, 'utf8'));
    const screen = loadScreenSource('elan-sim');
    const runs: string[] = [];
    const verbs = loadUiEffects();
    const hostFor = (values: UiValues, source = screen) => createUiScreenHost({
      source: () => source, values: () => values, verbs, run: verb => { runs.push(verb); },
    });
    const host = hostFor(snapshot);
    for (const [w, expected] of snapshots) {
      const rows = host.render({ w, h: 36 }, true);
      equal(rows.length, 36);
      for (const row of rows) equal(cellWidth(row), w);
      const sha256 = digest(rows);
      ctx.recorder.event('terminal.snapshot', { w, sha256 });
      equal(sha256, expected, `Unexpected screen at ${w} columns`);
    }
    equal(host.state().templateHash, HASH);
    const frames = [40, 80, 200].map(cols => chooseFrame({ frames: ['tile', 'popup', 'tab'] }, { cols, rows: 40 }));
    deepStrictEqual(frames, ['tab', 'popup', 'tile']);

    const source = { templateId: 'elan-sim@1', load: () => ({ ...screen, snapshot }) };
    const els = readElsSurfaceTemplate(source);
    const pwa = readPwaSurfaceTemplate(source);
    ok(els.ok && pwa.ok);
    for (const reader of [els, pwa]) {
      equal(reader.templateHash, HASH);
      deepStrictEqual(reader.readModel.areas.map(area => area.componentId), [
        'sim-controls@1', 'elan-picker@1', 'scene-list@1', 'tick-progress@1',
        'coalition-alarm@1', 'mail-topology@1', 'result-card@1',
      ]);
      deepStrictEqual(reader.readModel.bindings, [
        'agents', 'alarms', 'alarms/deadlock', 'alarms/log', 'alarms/pingpong', 'alarms/runaway',
        'alarms/silence', 'expect', 'mail', 'result', 'result/receipt', 'result/summary',
        'result/verdict', 'scenes', 'ticks', 'ui', 'ui/status',
      ].map(path => `run:elan-sim/${path}`));
    }
    ctx.recorder.event('surface.equivalence', { frames, els: els.templateHash, pwa: pwa.templateHash });

    const { ['run:elan-sim/ui']: _missing, ...rest } = snapshot;
    const missing = hostFor(rest).render({ w: 80, h: 36 }, true);
    equal(missing[0], '[—]'.padEnd(80));
    deepStrictEqual(missing.slice(1), host.render({ w: 80, h: 36 }, true).slice(1));
    equal(digest(missing), 'e1c9e829b7197e96abe8c20d013933c10c7b738b884e002db4ce19eb25dc5755');
    ctx.recorder.event('binding.missing', { badge: missing[0]!.trimEnd() });

    for (const [code, node] of [
      ['unknown-primitive-type', 'marquee: { value: x }'],
      ['undeclared-binding', 'text: { bind: "web:https://x" }'],
      ['decide-bypass', 'list: { onSubmit: { emit: decide } }'],
      ['empty-ui-input', ''],
    ] as const) {
      const broken = hostFor(snapshot, node ? {
        ...screen, componentYamls: { ...screen.componentYamls, 'sim-controls': `component: sim-controls@1\nbody:\n  - ${node}\n` },
      } : { screenYaml: '', componentYamls: {} });
      const rows = broken.render({ w: 80, h: 4 }, true);
      equal(rows[0]!.trimEnd(), '⚠ 화면을 열 수 없다');
      ok(broken.state().errors.some(error => error.startsWith(`[${code}]`)), code);
      ctx.recorder.event('screen.refused', { errors: broken.state().errors });
    }

    equal(host.key('r'), 'consumed');
    equal(host.emitAs('llm', 'decide').ok, false);
    equal(host.emitAs('graph-node', 'sim.nope').ok, false);
    deepStrictEqual(runs, ['sim.run']);
    deepStrictEqual(host.state().effects.map(e => [e.verb, e.ok]), [
      ['sim.run', true], ['decide', false], ['sim.nope', false],
    ]);
    ctx.recorder.event('emit.authorization', { runs, effects: host.state().effects });

    let now = 0;
    const hub = new UiBindingHub({ now: () => now });
    const uri = 'run:elan-sim/ticks';
    const pushes: unknown[] = [];
    ok(hub.openLayer('ticks', [uri], payload => { pushes.push([now, payload.values[uri]]); }).ok);
    // Bursts every 60 ms leave the newest value pending between quarter-second pushes.
    for (now = 0; now < 1000; now++) {
      if (now % 60 === 0) hub.publish(uri, now);
      hub.flushCoalesced();
    }
    deepStrictEqual(pushes, [[0, 0], [250, 240], [500, 480], [750, 720]]);
    equal(hub.pollingTimerCount(), 0);
    hub.closeLayer('ticks');
    equal(hub.activeSubscriptionCount(), 0);
    deepStrictEqual(hub.flushCoalesced(), []);
    ctx.recorder.event('binding.push', { pushes, subscriptions: hub.activeSubscriptionCount() });

    const bad = join(ctx.universeRoot, 'bad.yaml');
    writeFileSync(bad, 'component: bad@1\nbody:\n  - button: { label: x, key: z, onClick: { emit: sim.nope } }\n');
    const good = runUiLint([join(UI_SCREENS_DIR, 'elan-sim.yaml')]);
    const invalid = runUiLint([bad]);
    deepStrictEqual([good.code, invalid.code], [0, 1]);
    ok(good.out.endsWith('screen elan-sim@1 · fnv1a64:6cb29a63d7950ab9'));
    ok(invalid.out.includes("[unknown-verb] body[0].button.onClick: emit 'sim.nope' is not registered"));
    ctx.recorder.event('ui.lint', { good: good.code, invalid: invalid.code });
    return { ok: true };
  },
}];
