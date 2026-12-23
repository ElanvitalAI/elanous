import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname, relative, isAbsolute } from 'node:path';
import { winPolicy } from '../../../land-graph/win-real-machine.js';
import { runScenario, type ScenarioTransport } from '../../../land-graph/win-scenario-runner.js';
import type { SimWorldScenario } from '../types.js';
import { replay } from './rtcu-real-machine-spike.js';

const sha256 = '9dff50df08c635815f4b19da10f756605a34a79a48d4ba48712782502975a70e';
const masks = [{ kind: 'password', rect: [10, 20, 110, 120] }];

function checkOutput(root: string, dir: string) {
  const child = relative(root, dir);
  assert(child && !isAbsolute(child) && !child.startsWith('..'));
}

// Compare receipt paths without changing the native paths used for file I/O.
export function framePath(path: string | undefined) {
  return path?.replaceAll('\\', '/');
}

export function blockedReplay(root: string, truncated = false, fallback?: string) {
  const frozen = fallback === 'none';
  const rows = fallback ? [{ id: 'install', result: 'timeout', ms: 2000, ...(frozen ? {} : { sha256 }) }] : [
    { id: 'install', result: 'pass', ms: 50, sha256, install: { rc: 0, dir: true, key: true, fresh: true, busy: false, ms: 40 } },
    { id: 'first-window', result: 'pass', ms: 50, sha256 },
    { id: 'no-wsl', result: 'timeout', ms: 1900, sha256 },
  ];
  const steps = fallback ? [
    { id: 'install', start_ms: 0, end_ms: 2000, frames: [1, 4], masks, snapshot_source: fallback,
      ...(frozen ? { snapshot_reason: 'uia-frozen', snapshot_ms: 2000 } : {}) },
  ] : [
    { id: 'install', start_ms: 0, end_ms: 50, frames: [1, 1], masks: [] },
    { id: 'first-window', start_ms: 50, end_ms: 100, frames: null, masks: [] },
    { id: 'no-wsl', start_ms: 100, end_ms: 2000, frames: [2, truncated ? 3 : 4], masks },
  ];
  const args = replay(root, frozen ? 205 : fallback ? 204 : 203, rows.map(row => JSON.stringify(row)));
  return { ...args, capture: true,
    transport(alias: string, dir: string): ScenarioTransport {
      checkOutput(root, dir);
      const ssh = args.transport(alias, dir);
      return { ...ssh, async fetch(files) {
        if (files.includes('timeline.json')) {
          writeFileSync(join(dir, 'timeline.json'), JSON.stringify({ complete: false, steps,
            ...(truncated ? { reason: 'recording-truncated' } : {}) }));
        } else await ssh.fetch(files);
      } };
    },
  };
}

export function captureReplay(root: string, stale = false) {
  const last = stale ? { id: 'atelier', result: 'fail', reason: 'stale-window', ms: 42 }
    : { id: 'atelier', result: 'skip', reason: 'not-in-release', ms: 0 };
  const rows = [...['install','first-window','no-wsl','doctor'].map(id =>
    ({ id, result: 'pass', ms: 500, sha256, ...(id === 'doctor' ? { rc: 0 } : {}),
      ...(id === 'install' ? { install: { rc: 0, dir: true, key: true, fresh: true, busy: false, ms: 40 } } : {}) })), last];
  const steps = rows.map(({ id, result, ms }, i) => ({ id, result, start_ms: i * 500, end_ms: i * 500 + ms,
    frames: ms ? [i + 1, i + 1] : null, masks: i === 1 ? masks : [] }));
  const args = replay(root, stale ? 202 : 201, rows.map(row => JSON.stringify(row)));
  let directory = '';
  return {
    dir: () => directory,
    input: { ...args, capture: true, installer: 'elanous', skip: stale ? [] : ['atelier=not-in-release'],
      transport(alias: string, dir: string): ScenarioTransport {
        checkOutput(root, dir);
        directory = dir;
        const ssh = args.transport(alias, dir);
        return {
          ...ssh,
          async deploy(plan, options) {
            assert.equal(options.install.exe, 'Elanous.exe');
            assert.match(options.installer, /\/a{40}\/Elanous-setup\.exe$/);
            assert.equal(options.capture?.fps, 2);
            assert.equal(plan.at(-1)?.skip, stale ? undefined : 'not-in-release');
          },
          async fetch(files) {
            if (files.includes('timeline.json'))
              writeFileSync(join(dir, 'timeline.json'), JSON.stringify({ complete: !stale, steps }));
            else await ssh.fetch(files);
          },
        };
      },
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-AUTO-CAPTURE-DOCS-VIDEO',
  title: 'Elanous partial capture and stale Atelier window',
  async run(ctx) {
    for (const stale of [false, true]) {
      const { input, dir } = captureReplay(ctx.universeRoot, stale);
      const outcome = await runScenario(input);
      const files = readdirSync(dir()).sort();
      assert.deepEqual(files, [...(stale ? [] : ['capture.md']), 'doctor.png','first-window.png','frames','install.png','no-wsl.png','preflight.json','steps.json','timeline.json', ...(stale ? ['vision-plan.json'] : [])]);
      const timeline = JSON.parse(readFileSync(join(dir(), 'timeline.json'), 'utf8'));
      assert.deepEqual(timeline.steps[1].masks, [{ kind: 'password', rect: [10, 20, 110, 120] }]);
      const receipts = input.store.show(input.pr);
      if (stale) {
        assert.equal(outcome.result, 'fail');
        assert.equal(outcome.reason, 'stale-window');
        assert.equal(timeline.complete, false);
        assert.deepEqual(receipts.map(r => r.result), ['fail']);
      } else {
        assert.equal(outcome.result, 'partial');
        assert.equal(timeline.complete, true);
        assert.deepEqual(receipts, []);
        assert.deepEqual(readdirSync(join(dir(), 'frames')).sort(), ['00001.png','00002.png','00003.png','00004.png']);
        assert.equal(timeline.steps[4].frames, null);
      }
      ctx.recorder.event('desktop.capture', { result: outcome.result, complete: timeline.complete, receipts: receipts.length });
    }
    const blocked = blockedReplay(ctx.universeRoot);
    const outcome = await runScenario(blocked);
    assert.equal(outcome.reason, 'timeout');
    assert.deepEqual(blocked.store.show(blocked.pr).map(r => r.result), ['fail']);
    assert(outcome.log && outcome.lastFrame);
    const base = join(blocked.root, winPolicy().receipt_dir);
    assert.equal(readFileSync(join(base, outcome.lastFrame), 'utf8'), 'frame');
    const dir = dirname(join(base, outcome.log));
    const timeline = JSON.parse(readFileSync(join(dir, 'timeline.json'), 'utf8'));
    assert.equal(timeline.complete, false);
    assert.deepEqual(timeline.steps.map((s: { frames: unknown }) => s.frames), [[1, 1], null, [2, 4]]);
    assert.deepEqual(readdirSync(join(dir, 'frames')).sort(), ['00001.png','00002.png','00003.png','00004.png']);
    ctx.recorder.event('desktop.capture', { result: outcome.result, reason: outcome.reason, complete: timeline.complete });
    const first = blockedReplay(ctx.universeRoot, false, 'screen');
    const early = await runScenario(first);
    assert.equal(early.reason, 'timeout');
    assert.deepEqual(first.store.show(first.pr).map(r => r.result), ['fail']);
    assert(early.log && early.lastFrame);
    const log = join(base, early.log);
    assert.equal(JSON.parse(readFileSync(log, 'utf8')).lastFrame, 'install.png');
    assert.equal(readFileSync(join(base, early.lastFrame), 'utf8'), 'frame');
    const failed = JSON.parse(readFileSync(join(dirname(log), 'timeline.json'), 'utf8'));
    assert.equal(failed.complete, false);
    assert.equal(failed.steps[0].snapshot_source, 'screen');
    ctx.recorder.event('desktop.capture', { result: early.result, complete: failed.complete,
      source: failed.steps[0].snapshot_source, lastFrame: early.lastFrame });
    // UIA frozen: no masked final frame is possible — no image, only uia-frozen ⊕ the moment on the timeline
    const frozenRun = blockedReplay(ctx.universeRoot, false, 'none');
    const frozen = await runScenario(frozenRun);
    assert.equal(frozen.reason, 'timeout');
    assert.equal(frozen.lastFrame, undefined);
    const frozenDir = dirname(join(base, frozen.log!));
    assert.deepEqual(readdirSync(frozenDir).filter(f => f.endsWith('.png')), []);
    const frozenTimeline = JSON.parse(readFileSync(join(frozenDir, 'timeline.json'), 'utf8'));
    assert.deepEqual([frozenTimeline.steps[0].snapshot_source, frozenTimeline.steps[0].snapshot_reason, frozenTimeline.steps[0].snapshot_ms],
      ['none', 'uia-frozen', 2000]);
    ctx.recorder.event('desktop.capture', { result: frozen.result, source: 'none', reason: 'uia-frozen' });
    return { ok: true };
  },
}];
