// ELAN-SIM-ELS-SURFACE — the els side tab `sim` runs an Elan Sim scene through ONE YAML screen (graphs/ui/screens/elan-sim.yaml)
// · contract docs/goals/ELAN-SIM-ELS-SURFACE.contract.yaml (C1 screen = YAML · C2 test universe & authorization · C3 step = --ticks k
// · E1 engine rc 2 · E2 narrow/wide). The engine is the real runner (runElanSimFile) behind a fake exec, plus one real-process run.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runElanSimFile } from '../ux-sim/elan-sim/run.js';
import { sceneFolder } from '../ux-sim/elan-sim/scene.js';
import type { RightViewDeps } from './right-panel.js';
import { RIGHT_VIEWS } from './right-views/index.js';
import { createSimView } from './right-views/sim.js';
import type { EngineExec } from './ui-doors/elan-sim.js';
import { cellWidth } from './ui-primitives.js';

const REPO = resolve(import.meta.dir, '../..');
const DEPS: RightViewDeps = { changed: () => undefined, home: tmpdir() };
const work = (): string => mkdtempSync(join(tmpdir(), 'els-sim-test-'));

/** A fake exec that runs the REAL runner in-process for the scene named in argv (honours --ticks), recording every call. */
function inProcessExec(calls: Array<{ argv: readonly string[]; env: Readonly<Record<string, string>> }>): EngineExec {
  return async (argv, opts) => {
    calls.push({ argv, env: opts.env });
    expect(opts.stateDir.endsWith('/state')).toBe(true);
    const agent = argv[argv.indexOf('elan') + 1]!;
    const file = argv[argv.indexOf('--scene') + 1]!;
    const ticks = argv.includes('--ticks') ? Number(argv[argv.indexOf('--ticks') + 1]) : undefined;
    const r = await runElanSimFile(file, agent, ticks !== undefined ? { ticks } : {});
    return { code: r.receipt?.verdict === 'pass' ? 0 : 1, stdout: JSON.stringify([r.receipt ?? { errors: r.errors }]), stderr: '' };
  };
}

const pick = (view: ReturnType<typeof createSimView>, agent: string, scene: string): void => {
  expect(view.door.target(agent)).toBe(true);
  const scenes = readdirSync(join(REPO, 'src/ux-sim/elan-sim/scenes', sceneFolder(agent))).filter(f => f.endsWith('.yaml')).sort().map(f => f.replace(/\.yaml$/, ''));
  const i = scenes.indexOf(scene);
  expect(scenes).toContain(scene);
  view.door.run('sim.select', { list: 'scenes', index: i });
};

describe('ELAN-SIM-ELS-SURFACE — sim side tab', () => {
  test('the sim view is a registered right-sidetab mode (ctrl+b E cycle · config els.rightView: sim)', () => {
    expect(RIGHT_VIEWS.map(v => v.id)).toContain('sim');
  });

  test('C1: Elan → scene → r → tick table · coalition alarms · mail flow · result PASS — drawn from YAML composites only', async () => {
    const calls: Array<{ argv: readonly string[]; env: Readonly<Record<string, string>> }> = [];
    const view = createSimView(DEPS, { workRoot: work(), exec: inProcessExec(calls) });
    pick(view, 'brd', 'BRD-TRIGGER-STARVATION');
    const before = view.render({ w: 60, h: 40 }, true).join('\n');
    expect(before).toContain('대기 · brd/BRD-TRIGGER-STARVATION');
    expect(before).toContain('┌ 엘란 ');
    expect(before).toContain('┌ 장면 ');
    expect(before).not.toContain('┌ 틱 진행 ');                        // `when:` hides the run areas until a run exists

    expect(view.key('r')).toBe('consumed');                         // button key → emit sim.run → authorized → door
    await view.door.settled();
    const rows = view.render({ w: 60, h: 40 }, true);
    const screen = rows.join('\n');
    expect(screen).toContain('완료 · PASS');
    expect(screen).toContain('┌ 틱 진행 ');
    expect(screen).toContain('┌ 연합 경보 ');
    expect(screen).toContain('[!침묵 1]');                            // the scene's silence alarm, tone error
    expect(screen).toContain('┌ 우편 흐름 ');
    expect(screen).toContain('◉[BRD]');
    expect(screen).toContain('┌ 결과 ');
    expect(screen).toContain('[+PASS]');
    expect(screen).toContain('영수: receipts/brd/BRD-TRIGGER-STARVATION.json');
    expect(calls).toHaveLength(1);
    // the receipt is kept: the «last result» column of the scene list reads it
    view.door.run('sim.select', { list: 'scenes', index: 0 });
    expect(view.render({ w: 60, h: 40 }, true).join('\n')).toMatch(/BRD-TRIGGER-STAR.*PASS/);
  });

  test('an organ (`organ:…`) keeps its name and its receipt lies in a folder Windows can make', async () => {
    const root = work(), view = createSimView(DEPS, { workRoot: root, exec: inProcessExec([]) });
    pick(view, 'organ:event-prep', 'ELAN-SIM-BIND-ORGAN');
    expect(view.render({ w: 60, h: 60 }, true).join('\n')).toContain('대기 · organ:event-prep/ELAN-SIM-BIND-ORGAN');
    expect(view.key('r')).toBe('consumed');
    await view.door.settled();
    const screen = view.render({ w: 60, h: 60 }, true).join('\n');
    expect(screen).toContain('완료 · PASS');
    expect(readdirSync(root, { recursive: true }).map(String).filter(p => p.endsWith('ELAN-SIM-BIND-ORGAN.json'))).toEqual([join('receipts', 'organ~event-prep', 'ELAN-SIM-BIND-ORGAN.json')]);
    view.door.run('sim.select', { list: 'scenes', index: 0 });
    expect(view.render({ w: 60, h: 60 }, true).join('\n')).toMatch(/ELAN-SIM-BIND.*PASS/); // the list reads the same receipt back
  });

  test('C2: the engine runs only in the TEST universe — --test=<work>/state · --config-dir <work>/config · operating env stripped', () => {
    const root = work();
    const prev = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = '/operating/state';
    try {
      const view = createSimView(DEPS, { workRoot: root, exec: inProcessExec([]) });
      const call = view.door.engineCall('brd', '/x/BRD-RATE-VS-STOCK.yaml');
      expect(call.args).toEqual([`--test=${join(root, 'state')}`, '--config-dir', join(root, 'config'), 'sim', 'elan', 'brd', '--scene', '/x/BRD-RATE-VS-STOCK.yaml', '--json']);
      expect(call.stateDir).toBe(join(root, 'state'));
      expect(call.env.ELANOUS_STATE_DIR).toBeUndefined();               // the operating value never reaches the child …
      expect(call.child.env.ELANOUS_STATE_DIR).toBe(join(root, 'state')); // … spawnElanous stamps the TEST universe instead
      expect(call.child.argv[1]).toBe(join(REPO, 'bin', 'elanous.mjs'));   // this tree's bin (test universe), never the install
    } finally {
      if (prev === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prev;
    }
  });

  test('C2: emits are authorized before the door runs — unregistered verb and non-human decide refused, nothing executed', async () => {
    const calls: Array<{ argv: readonly string[]; env: Readonly<Record<string, string>> }> = [];
    const view = createSimView(DEPS, { workRoot: work(), exec: inProcessExec(calls) });
    view.render({ w: 60, h: 40 }, true);
    // an unknown key does nothing; Esc goes back to els
    expect(view.key('z')).toBe('consumed');
    expect(view.key('\u001b')).toBe('pass');
    expect(view.host.emitAs('llm', 'decide').ok).toBe(false);
    expect(view.host.emitAs('human-key', 'sim.erase-ops').reason).toContain('unknown emit verb');
    expect(view.host.emitAs('mcp', 'decide', { id: 'x' }).reason).toContain('requires human-key');
    expect(calls).toHaveLength(0);
    expect(view.host.state().effects.every(e => !e.ok)).toBe(true);
  });

  test('C3: step mode — ticks 1..k revealed equal the receipt of a --ticks k prefix run (stub brain is deterministic)', async () => {
    const view = createSimView(DEPS, { workRoot: work(), exec: inProcessExec([]) });
    pick(view, 'brd', 'BRD-TRIGGER-STARVATION');
    view.render({ w: 60, h: 40 }, true);
    view.key('p');                                                   // step mode on before the run
    view.key('r');
    await view.door.settled();
    expect(view.door.state().revealed).toBe(0);
    view.key('.');
    view.key('.');
    expect(view.door.state().revealed).toBe(2);
    const shown = (view.door.values()['run:elan-sim/ticks'] as { rows: Array<{ 틱: number; 행동: string }> }).rows;
    const prefix = await runElanSimFile(join(REPO, 'src/ux-sim/elan-sim/scenes/brd/BRD-TRIGGER-STARVATION.yaml'), 'brd', { ticks: 2 });
    expect(shown.map(r => r.틱)).toEqual(prefix.receipt!.ticks.map(t => t.tick));
    expect(shown.map(r => r.행동)).toEqual(prefix.receipt!.ticks.map(t => t.actions.map(a => a.row).join(',') || (t.woke ? '—' : '(안 깸)')));
    expect(view.door.values()['run:elan-sim/result']).toBeUndefined();   // no verdict before every tick is shown
    expect(view.render({ w: 60, h: 40 }, true).join('\n')).toContain('틱 2/4 · 멈춤');
    view.key('p');                                                   // resume = reveal all
    expect(view.render({ w: 60, h: 40 }, true).join('\n')).toContain('완료 · PASS');
  });

  test('E1: engine rc 2 with no receipt → result card «Unsupported» with the reason · never PASS · the screen still draws', async () => {
    const exec: EngineExec = async () => ({ code: 2, stdout: '', stderr: 'boom\nsim elan: unsupported brain live' });
    const view = createSimView(DEPS, { workRoot: work(), exec });
    view.render({ w: 60, h: 40 }, true);
    view.key('r');
    await view.door.settled();
    const screen = view.render({ w: 60, h: 40 }, true).join('\n');
    expect(screen).toContain('완료 · Unsupported');
    expect(screen).toContain('[Unsupported]');
    expect(screen).toContain('unsupported brain live');
    expect(screen).not.toContain('PASS');
  });

  test('E1b: the two real rc-2 outputs — a refused scene row (장면 거절) and an unsupported receipt — never PASS', async () => {
    const refused: EngineExec = async () => ({ code: 2, stdout: JSON.stringify([{ file: 'X.yaml', errors: ['X.yaml: unknown key foo'] }]), stderr: '' });
    const a = createSimView(DEPS, { workRoot: work(), exec: refused });
    a.render({ w: 60, h: 40 }, true); a.key('r'); await a.door.settled();
    const sa = a.render({ w: 60, h: 40 }, true).join('\n');
    expect(sa).toContain('[Unsupported]');
    expect(sa).toContain('장면 거절: X.yaml: unknown key foo');
    expect(sa).not.toContain('PASS');
    const real = await runElanSimFile(join(REPO, 'src/ux-sim/elan-sim/scenes/brd/BRD-RATE-VS-STOCK.yaml'), 'brd');
    const unsupported: EngineExec = async () => ({ code: 2, stdout: JSON.stringify([{ ...real.receipt!, verdict: 'unsupported', reason: 'brain live — M0 는 stub 만' }]), stderr: '' });
    const b = createSimView(DEPS, { workRoot: work(), exec: unsupported });
    b.render({ w: 60, h: 40 }, true); b.key('r'); await b.door.settled();
    const sb = b.render({ w: 60, h: 40 }, true).join('\n');
    expect(sb).toContain('[Unsupported]');
    expect(sb).toContain('brain live');
    expect(sb).not.toContain('PASS');
  });

  test('a select or a second r while the engine runs is ignored — one engine, the shown run is never overwritten (review r2)', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((done) => { release = done; });
    const calls: Array<{ argv: readonly string[]; env: Readonly<Record<string, string>> }> = [];
    const real = inProcessExec([]);
    const slow: EngineExec = async (argv, opts) => { calls.push({ argv, env: opts.env }); await gate; return real(argv, opts); };
    const view = createSimView(DEPS, { workRoot: work(), exec: slow });
    pick(view, 'brd', 'BRD-RATE-VS-STOCK');
    view.render({ w: 60, h: 40 }, true);
    view.key('r');
    view.door.run('sim.select', { list: 'scenes', index: 0 });
    view.key('r');
    expect(calls).toHaveLength(1);
    expect(view.door.state().scene).toBe('BRD-RATE-VS-STOCK');
    release();
    await view.door.settled();
    expect(view.render({ w: 60, h: 40 }, true).join('\n')).toContain('완료 · PASS');
  });

  test('E2: narrow (30) and wide (80) side tabs — exactly h rows of exactly w cells (Hangul counted as 2)', async () => {
    const view = createSimView(DEPS, { workRoot: work(), exec: inProcessExec([]) });
    pick(view, 'brd', 'BRD-RATE-VS-STOCK');
    view.render({ w: 30, h: 20 }, true);
    view.key('r');
    await view.door.settled();
    for (const size of [{ w: 30, h: 20 }, { w: 80, h: 44 }]) {
      const rows = view.render(size, true);
      expect(rows).toHaveLength(size.h);
      for (const row of rows) expect(cellWidth(row)).toBe(size.w);
    }
  });

  test('re-entry: a slot whose changed() renders (and creates the view on first render) never recurses — review r1 · aws2 stack overflow', async () => {
    const made = new Map<string, ReturnType<typeof createSimView>>();
    let repaints = 0;
    const deps: RightViewDeps = { home: tmpdir(), changed: () => { repaints += 1; current().render({ w: 50, h: 30 }, true); } };
    // the slot's own shape (right-panel.ts createRightViews): the instance is kept only after create() returns
    const current = (): ReturnType<typeof createSimView> => {
      let one = made.get('sim');
      if (!one) { one = createSimView(deps, { workRoot: work(), exec: inProcessExec([]) }); made.set('sim', one); }
      return one;
    };
    const first = current().render({ w: 50, h: 30 }, true);
    expect(first.join('\n')).toContain('┌ 엘란 ');
    expect(made.size).toBe(1);
    current().key('r');
    await current().door.settled();
    await Promise.resolve();
    expect(repaints).toBeLessThan(10);
    expect(current().render({ w: 50, h: 30 }, true).join('\n')).toContain('완료 · PASS');
  });

  test('U1: a real engine process in the test universe — receipt written under the work root, PASS', async () => {
    const root = work();
    const view = createSimView(DEPS, { workRoot: root });
    pick(view, 'brd', 'BRD-RATE-VS-STOCK');
    view.render({ w: 60, h: 40 }, true);
    view.key('r');
    await view.door.settled();
    expect(view.render({ w: 60, h: 40 }, true).join('\n')).toContain('완료 · PASS');
    const receipt = JSON.parse(readFileSync(join(root, 'receipts', 'brd', 'BRD-RATE-VS-STOCK.json'), 'utf8')) as { schema: string; verdict: string };
    expect(receipt.schema).toBe('elan-sim-receipt@1');
    expect(receipt.verdict).toBe('pass');
  }, 30_000);
});
