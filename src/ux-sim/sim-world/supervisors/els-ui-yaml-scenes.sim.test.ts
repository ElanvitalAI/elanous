// ELS-UI-YAML-SIM-SCENES — the widget sim of a YAML screen (내부 문서 `ELS-UI-YAML` §10a · contract
// docs/goals/ELS-UI-YAML-SIM-SCENES.contract.yaml). Seven axes on the first-party screen elan-sim@1, expectations as LITERALS:
//   ① terminal render 80/120/200 (+ chooseFrame tab/popup/tile) ② PWA reads the same template hash ③ a missing source = «—» in that
//   cell only ④ broken YAML refused (4 codes) ⑤ emits only after authorization ⑥ hub push coalesced to 4 Hz · 0 layers = 0 subs
//   ⑦ `els ui lint` as a scene (rc 0 / 1).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readPwaSurfaceTemplate } from '../../../../apps/pwa/src/lib/ui-template-reader.js';
import { chooseFrame } from '../../../els/elements/element.js';
import { UiBindingHub } from '../../../els/ui-bind.js';
import { loadUiEffects } from '../../../els/ui-effects.js';
import { lintUiFile, runUiLint } from '../../../els/ui-lint.js';
import { cellWidth } from '../../../els/ui-primitives.js';
import { createUiScreenHost, loadScreenSource, type UiValues } from '../../../els/ui-screen-host.js';
import { readElsSurfaceTemplate } from '../../../els/ui-template-reader.js';

const REPO = resolve(import.meta.dir, '../../../..');
const VALUES = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures/elan-sim-screen-values.json'), 'utf8')) as UiValues;
const HASH = 'fnv1a64:6cb29a63d7950ab9';

const SNAPSHOT_80 = [
  "[+완료 · PASS]",
  "< [r] 실행 >              < [p] 멈춤 >              < [.] 한틱 >",
  "┌ 엘란 ────────────────────────────────────────────────────────────────────────┐",
  "│▸ ● brd  3장면 ✓                                                              │",
  "│    dsp  1장면                                                                │",
  "│    federation  1장면                                                         │",
  "│                                                                              │",
  "└──────────────────────────────────────────────────────────────────────────────┘",
  "┌ 장면 ────────────────────────────────────────────────────────────────────────┐",
  "│  장면                     결함                     마지막                    │",
  "│──────────────────────────────────────────────────────────────────────────────│",
  "│   BRD-DENY-LIST                                    —                         │",
  "│  ●BRD-RATE-VS-STOCK                                PASS                      │",
  "└──────────────────────────────────────────────────────────────────────────────┘",
  "┌ 틱 진행 ─────────────────────────────────────────────────────────────────────┐",
  "│  틱                 KPI                행동               거절               │",
  "│──────────────────────────────────────────────────────────────────────────────│",
  "│> 1                  11 위반            ask-dsp            1                  │",
  "│                                                                              │",
  "│  판정                                  기대                                  │",
  "│──────────────────────────────────────────────────────────────────────────────│",
  "│  ✓                                     no-action-refused @1                  │",
  "│  ✓                                     acted row=ask-dsp @1                  │",
  "└──────────────────────────────────────────────────────────────────────────────┘",
  "┌ 연합 경보 ───────────────────────────────────────────────────────────────────┐",
  "│[핑퐁 0]           [침묵 0]           [폭주 0]           [교착 0]             │",
  "│경보 없음                                                                     │",
  "└──────────────────────────────────────────────────────────────────────────────┘",
  "┌ 우편 흐름 ───────────────────────────────────────────────────────────────────┐",
  "│◉[BRD] ─ ◎[DSP]                                                               │",
  "│  BRD ──▶ DSP ×1                                                              │",
  "└──────────────────────────────────────────────────────────────────────────────┘",
  "┌ 결과 ────────────────────────────────────────────────────────────────────────┐",
  "│[+PASS]            기대 4/4 · 틱 1 · 두뇌 2회                                 │",
  "│영수: receipts/brd/BRD-RATE-VS-STOCK.json                                     │",
  "└──────────────────────────────────────────────────────────────────────────────┘",
];

const hostOf = (values: UiValues, runs: string[] = []) =>
  createUiScreenHost({ source: () => loadScreenSource('elan-sim'), values: () => values, verbs: loadUiEffects(), run: (verb) => { runs.push(verb); } });

describe('ELS-UI-YAML-SIM-SCENES — widget sim of elan-sim@1', () => {
  test('① terminal render: 80 cols = the literal snapshot · 120 / 200 = exact cells · frame tab / popup / tile by width', () => {
    const host = hostOf(VALUES);
    expect(host.render({ w: 80, h: 36 }, true).map(r => r.trimEnd())).toEqual(SNAPSHOT_80);
    for (const w of [80, 120, 200]) {
      const rows = host.render({ w, h: 36 }, true);
      expect(rows).toHaveLength(36);
      for (const row of rows) expect(cellWidth(row)).toBe(w);
      expect(rows[2]).toBe(`┌ 엘란 ${'─'.repeat(w - 8)}┐`);
    }
    expect(host.state().templateHash).toBe(HASH);
    expect([40, 80, 200].map(cols => chooseFrame({ frames: ['tile', 'popup', 'tab'] }, { cols, rows: 40 }))).toEqual(['tab', 'popup', 'tile']);
  });

  test('② PWA equivalence: the PWA and els readers read the same template hash, areas and bindings', () => {
    const src = loadScreenSource('elan-sim');
    const source = { templateId: 'elan-sim@1', load: () => ({ screenYaml: src.screenYaml, componentYamls: src.componentYamls, snapshot: VALUES }) };
    const pwa = readPwaSurfaceTemplate(source);
    const els = readElsSurfaceTemplate(source);
    expect(pwa.ok && els.ok).toBe(true);
    if (!pwa.ok || !els.ok) return;
    expect(pwa.templateHash).toBe(HASH);
    expect(els.templateHash).toBe(HASH);
    expect(pwa.readModel.areas.map(a => a.componentId)).toEqual(els.readModel.areas.map(a => a.componentId));
    expect(pwa.readModel.bindings).toEqual(els.readModel.bindings);
  });

  test('③ a missing source = «—» in that cell only — every other row byte-identical', () => {
    const full = hostOf(VALUES).render({ w: 80, h: 36 }, true);
    const { ['run:elan-sim/ui']: _drop, ...rest } = VALUES as Record<string, unknown>;
    const less = hostOf(rest).render({ w: 80, h: 36 }, true);
    const diff = full.map((row, i) => (row === less[i] ? -1 : i)).filter(i => i >= 0);
    expect(diff).toEqual([0]);
    expect(less[0]!.trimEnd()).toBe('[—]');
    // an ARRAY source (the Elan list) missing: only that box's body changes, every other row byte-identical
    const { ['run:elan-sim/agents']: _agents, ...noAgents } = VALUES as Record<string, unknown>;
    const lessList = hostOf(noAgents).render({ w: 80, h: 36 }, true);
    const changed = full.map((row, i) => (row === lessList[i] ? -1 : i)).filter(i => i >= 0);
    expect(changed).toEqual([3, 4, 5]);
    expect(lessList[3]!.trimEnd()).toBe(`│▸ —${' '.repeat(75)}│`);
  });

  test('④ broken YAML is refused to open — unknown primitive · undeclared source · decide bypass · empty input', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ui-bad-'));
    const cases: Array<[string, string]> = [
      ['unknown-primitive-type', 'component: bad@1\nbody:\n  - marquee: { value: x }\n'],
      ['undeclared-binding', 'component: bad@1\nbody:\n  - text: { bind: "web:https://x" }\n'],
      ['decide-bypass', 'component: bad@1\nbody:\n  - list: { onSubmit: { emit: decide } }\n'],
      ['empty-ui-input', ''],
    ];
    for (const [code, text] of cases) {
      const file = join(dir, `${code}.yaml`);
      writeFileSync(file, text);
      const row = lintUiFile(file);
      expect(row.ok).toBe(false);
      expect(row.issues.join('\n')).toContain(code);
    }
    // the host draws the refusal instead of a blank panel
    const host = createUiScreenHost({ source: () => ({ screenYaml: 'screen: bad@1\nlayout: { cols: [1], rows: [1] }\nareas:\n  - { use: marquee }\n', componentYamls: {} }), values: () => ({}), verbs: loadUiEffects(), run: () => undefined });
    const rows = host.render({ w: 60, h: 4 }, true);
    expect(rows[0]!.trimEnd()).toBe('⚠ 화면을 열 수 없다');
    expect(rows[1]).toContain('[unknown-primitive-type]');
  });

  test('⑤ emits run only after authorization — registered verb ok · unknown verb and non-human decide refused · nothing run', () => {
    const runs: string[] = [];
    const host = hostOf(VALUES, runs);
    host.render({ w: 80, h: 36 }, true);
    expect(host.key('r')).toBe('consumed');
    expect(runs).toEqual(['sim.run']);
    expect(host.emitAs('llm', 'decide').ok).toBe(false);
    expect(host.emitAs('graph-node', 'sim.format-disk').ok).toBe(false);
    expect(runs).toEqual(['sim.run']);
    expect(host.state().effects.map(e => `${e.verb}:${e.ok}`)).toEqual(['sim.run:true', 'decide:false', 'sim.format-disk:false']);
  });

  test('the cursor follows a list that shrinks — ▸ stays visible and ⏎ sends the row that is drawn (review r2)', () => {
    const runs: Array<Readonly<Record<string, unknown>>> = [];
    let values: UiValues = VALUES;
    const host = createUiScreenHost({ source: () => loadScreenSource('elan-sim'), values: () => values, verbs: loadUiEffects(), run: (_verb, args) => { runs.push(args); } });
    host.render({ w: 80, h: 36 }, true);
    host.key('j'); host.key('j');
    values = { ...VALUES, 'run:elan-sim/agents': ['● brd  3장면 ✓'] };
    const rows = host.render({ w: 80, h: 36 }, true);
    expect(rows[3]!.trimEnd()).toBe(`│▸ ● brd  3장면 ✓${' '.repeat(62)}│`);
    host.key('\r');
    expect(runs.at(-1)).toEqual({ list: 'agents', index: 0, item: '● brd  3장면 ✓' });
    // unfocused: no cursor mark
    expect(host.render({ w: 80, h: 36 }, false)[3]!.startsWith('│  ● brd')).toBe(true);
  });

  test('⑥ event push: an open layer gets pushes coalesced to 4 Hz · no polling timer · 0 open layers = 0 subscriptions', () => {
    let now = 0;
    const hub = new UiBindingHub({ now: () => now });
    const pushes: number[] = [];
    expect(hub.openLayer('L', ['run:elan-sim/ticks'], () => { pushes.push(now); }).ok).toBe(true);
    for (let i = 0; i < 10; i += 1) { now = i * 20; hub.publish('run:elan-sim/ticks', { rows: [i] }); }   // 10 events in 200 ms
    expect(pushes).toEqual([0]);
    now = 250;
    expect(hub.flushCoalesced()).toEqual(['L']);
    expect(pushes).toEqual([0, 250]);
    expect(hub.pollingTimerCount()).toBe(0);
    hub.closeLayer('L');
    expect(hub.activeSubscriptionCount()).toBe(0);
  });

  test('⑦ `els ui lint` as a scene (the command body the CLI runs): the shipped screen rc 0 · a broken composite rc 1', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ui-lint-'));
    const bad = join(dir, 'bad.yaml');
    writeFileSync(bad, 'component: bad@1\nbody:\n  - button: { label: x, key: z, onClick: { emit: sim.nope } }\n');
    const screen = join(REPO, 'graphs/ui/screens/elan-sim.yaml');
    const good = runUiLint([screen]);
    expect(good.code).toBe(0);
    expect(good.out).toBe(`✓ ${screen} · screen elan-sim@1 · ${HASH}`);
    const broken = runUiLint([screen, bad]);
    expect(broken.code).toBe(1);
    expect(broken.out).toContain("[unknown-verb] body[0].button.onClick: emit 'sim.nope' is not registered");
  });
});
