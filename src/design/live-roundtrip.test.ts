import { expect, test } from 'bun:test';
import { createDesignBoard } from './design-model.js';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyDesignRoundtrip, applyToCode } from '../../apps/desktop/src/design/apply-to-code.js';
import { editToCode, layerFromCode, type RoundtripPorts } from './live-roundtrip.js';

const board = createDesignBoard({ id: 'board', projectId: 'project', title: 'Board', updatedAt: '2026-01-01T00:00:00Z', frames: [{ id: 'frame', title: 'Frame', stepId: null, device: 'web', width: 800, height: 600, layers: [{ id: 'button', name: 'Button', kind: 'button', tokenRefs: {}, dataEl: 'button', source: { file: 'style.css', selector: '.button' }, style: { radius: 8 } }] }] });
const before = '.button { border-radius: 8px; }';
const after = '.button { border-radius: 16px; }';

function fixture() {
  let css = before; let reloads = 0; let writes = 0;
  const ports: RoundtripPorts = {
    read: () => css,
    preview: () => ({ status: 'ready', file: '/project/style.css', selector: '.button', before, after, changedLines: [1] }),
    apply: (_file, _patches, expected) => { if (css !== expected) return { status: 'rejected', reason: 'conflict', nextAction: 'Review' }; css = after; writes++; return { status: 'applied', reason: 'saved', nextAction: '' }; },
    reload: async () => { reloads++; },
    computed: async () => '16px',
  };
  return { ports, css: () => css, reloads: () => reloads, writes: () => writes, change: () => { css = '.button { border-radius: 12px; }'; } };
}

test('applies one edit, reloads, and reads the computed value', async () => {
  const f = fixture();
  expect(await editToCode(f.ports, '/project', board, 'button', { 'border-radius': '16px' })).toEqual({ state: 'applied', computed: '16px' });
  expect(f.css()).toBe('.button { border-radius: 16px; }');
  expect(f.reloads()).toBe(1);
});

test('uses the real file writer and rejects a stale expected version', async () => {
  const project = mkdtempSync(join(tmpdir(), 'roundtrip-'));
  const file = join(project, 'style.css');
  try {
    writeFileSync(file, before);
    let shown = '';
    const result = await applyDesignRoundtrip(project, board, 'button', { 'border-radius': '16px' }, {
      reload: async () => { shown = readFileSync(file, 'utf8'); },
      computed: async () => shown === after ? '16px' : null,
    });
    expect(result).toEqual({ state: 'applied', computed: '16px' });
    expect(readFileSync(file, 'utf8')).toBe(after);
    expect(applyToCode({ project, file }, [{ selector: '.button', properties: { 'border-radius': '32px' } }], before).reason).toContain('conflict');
    expect(readFileSync(file, 'utf8')).toBe(after);
  } finally { rmSync(project, { recursive: true, force: true }); }
});

test('reads a code edit back into the anchored layer', () => {
  const result = layerFromCode(board, 'button', '.button { border-radius: 24px; }');
  expect(result.frames[0]!.layers[0]!.style!.radius).toBe(24);
  expect(board.frames[0]!.layers[0]!.style!.radius).toBe(8);
  expect(layerFromCode(board, 'button', '.button { border-radius: var(--radius); }')).toBe(board);
  expect(layerFromCode(board, 'button', '.button { border-radius: 8px; border-radius: var(--radius); }')).toBe(board);
});

test('an empty edit never previews, writes or reloads', async () => {
  const f = fixture();
  let previews = 0;
  const preview = f.ports.preview;
  f.ports.preview = (...args) => { previews++; return preview(...args); };
  expect(await editToCode(f.ports, '/project', board, 'button', {})).toEqual({ state: 'failed', why: 'No property was selected.' });
  expect(previews).toBe(0);
  expect(f.writes()).toBe(0);
  expect(f.reloads()).toBe(0);
});

test('conflicts, missing anchors and failed writes never reload', async () => {
  const f = fixture(); f.change();
  expect((await editToCode(f.ports, '/project', board, 'button', { 'border-radius': '16px' })).state).toBe('conflict');
  expect((await editToCode(f.ports, '/project', board, 'unknown', { 'border-radius': '16px' })).state).toBe('no-anchor');
  f.ports.read = () => before;
  f.ports.apply = () => ({ status: 'error', reason: 'Write failed', nextAction: 'Retry' });
  expect((await editToCode(f.ports, '/project', board, 'button', { 'border-radius': '16px' })).state).toBe('failed');
  expect(f.writes()).toBe(0); expect(f.reloads()).toBe(0);
});
