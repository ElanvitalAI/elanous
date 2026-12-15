import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPhotoCraft, runPhotoCraft } from './photocraft.js';

test('rejects a missing engine before touching the destination', async () => {
  const engine = createPhotoCraft({ executable: async () => undefined });
  const result = await engine.exportLayeredPsd({
    width: 1, height: 1, layers: [{ name: '배경', kind: 'image', path: '/missing.png' }],
  }, '/unused.psd', new AbortController().signal);
  expect(result).toMatchObject({ ok: false, code: 'engine-missing' });
});

test('Windows keeps Korean Type with a missing font and a PostScript name in UTF-8 stdout', async () => {
  const root = await mkdtemp(join(tmpdir(), 'photocraft-win-test-'));
  try {
    const background = join(root, 'background.png');
    const dest = join(root, 'panel.psd');
    const name = '한글 문구';
    const text = '누리온 전시 안내';
    const font = 'Nanum Gothic';
    await writeFile(background, 'fixture');
    const engine = createPhotoCraft({
      platform: 'win32',
      executable: async () => process.execPath,
      async run(binary, args, cwd, signal) {
        const commands = args.filter((_, index) => args[index - 1] === '--cmd');
        if (commands.includes('type.fonts')) {
          return JSON.stringify({ command: 'type.fonts', result: { families: [] } });
        }
        if (args[0] === 'info') {
          const receipt = { width: 1, height: 1, layers: [
            { name, kind: 'Type', text: { text, font: 'NanumGothic' } },
            { name: '배경 그림', kind: 'Pixel' },
          ] };
          return runPhotoCraft(binary, ['-e', `process.stdout.write(Buffer.from(${JSON.stringify(JSON.stringify(receipt))}, 'utf8'))`], cwd, signal);
        }
        expect(commands).toEqual(['image.imageSize', 'layer.renameLayer', 'type.create']);
        await writeFile(join(cwd, args.at(-1)!), 'PSD fixture');
        const receipts = commands.map(command => JSON.stringify({ command, result: null })).join('\n');
        return runPhotoCraft(binary, ['-e', `
          console.error("warning: font 'Nanum Gothic' is not installed; text may render using a fallback face");
          process.stdout.write(${JSON.stringify(receipts)});
        `], cwd, signal);
      },
    });
    const result = await engine.exportLayeredPsd({
      width: 1, height: 1, layers: [
        { name, kind: 'text', text, font, pt: 12, color: '#ffffff', baseline: [0, 0],
          raster: { path: background, center: [0, 0] } },
        { name: '배경 그림', kind: 'image', path: background },
      ],
    }, dest, new AbortController().signal);
    expect(result).toMatchObject({ ok: true, layers: [{ name, kind: 'Type' }, { name: '배경 그림', kind: 'Pixel' }] });
    expect(await readFile(dest, 'utf8')).toBe('PSD fixture');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

function parseSteps(args: string[]) {
  const steps: Array<{ id: string; params: Record<string, unknown> }> = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--cmd') {
      const params = args[i + 2] === '--params' ? JSON.parse(args[i + 3]!) as Record<string, unknown> : {};
      steps.push({ id: args[i + 1]!, params });
    }
  }
  return steps;
}

test('passes title weight 700 and keyword weights to type.create and verifies reopen weight', async () => {
  const root = await mkdtemp(join(tmpdir(), 'photocraft-weight-pass-'));
  try {
    const background = join(root, 'background.png');
    const dest = join(root, 'panel.psd');
    await writeFile(background, 'fixture');
    const seenWeights = new Map<string, unknown>();
    const engine = createPhotoCraft({
      platform: 'darwin',
      executable: async () => process.execPath,
      async run(_binary, args, cwd) {
        const steps = parseSteps(args);
        if (steps.some(step => step.id === 'type.fonts')) {
          return JSON.stringify({ command: 'type.fonts', result: { families: ['Nanum Gothic'] } });
        }
        if (args[0] === 'info') {
          return JSON.stringify({
            width: 100, height: 100,
            layers: [
              { name: '제목', kind: 'Type', text: { text: '누리온', font: 'Nanum Gothic', sizePt: 48, runs: [{ len: 9, style: { weight: seenWeights.get('제목') } }] } },
              { name: '부제', kind: 'Type', text: { text: '전시 안내', font: 'Nanum Gothic', sizePt: 24, runs: [{ len: 13, style: { weight: seenWeights.get('부제') } }] } },
              { name: '본문', kind: 'Type', text: { text: '부스 설명', font: 'Nanum Gothic', sizePt: 16, runs: [{ len: 13, style: { weight: seenWeights.get('본문') } }] } },
              { name: '배경 그림', kind: 'Pixel' },
            ],
          });
        }
        const typeSteps = steps.filter(step => step.id === 'type.create');
        expect(typeSteps.map(step => [step.params.name, step.params.weight])).toEqual([
          ['본문', 400],
          ['부제', 700],
          ['제목', 700],
        ]);
        for (const step of typeSteps) seenWeights.set(String(step.params.name), step.params.weight);
        await writeFile(join(cwd, args.at(-1)!), 'PSD fixture');
        return steps.map(step => JSON.stringify({ command: step.id, result: null })).join('\n');
      },
    });
    const result = await engine.exportLayeredPsd({
      width: 100, height: 100,
      layers: [
        { name: '제목', kind: 'text', text: '누리온', font: 'Nanum Gothic', pt: 48, color: '#ffffff', baseline: [10, 20], weight: '700', raster: { path: background, center: [50, 50] } },
        { name: '부제', kind: 'text', text: '전시 안내', font: 'Nanum Gothic', pt: 24, color: '#ffffff', baseline: [10, 50], weight: 'bold', raster: { path: background, center: [50, 50] } },
        { name: '본문', kind: 'text', text: '부스 설명', font: 'Nanum Gothic', pt: 16, color: '#ffffff', baseline: [10, 80], weight: 'normal', raster: { path: background, center: [50, 50] } },
        { name: '배경 그림', kind: 'image', path: background },
      ],
    }, dest, new AbortController().signal);
    expect(result).toMatchObject({ ok: true });
    if (result.ok) expect(result.detail).toBeUndefined();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test.each([
  { weight: 400 },
  { runs: [{ len: 9, style: { weight: 400 } }] },
  { runs: [{ len: 6, style: { weight: 700 } }, { len: 3, style: { weight: 400 } }] },
])('reports the Type layer with a reopened weight mismatch %j', async reported => {
  const root = await mkdtemp(join(tmpdir(), 'photocraft-weight-mismatch-'));
  try {
    const background = join(root, 'background.png');
    const dest = join(root, 'panel.psd');
    await writeFile(background, 'fixture');
    const engine = createPhotoCraft({
      platform: 'darwin',
      executable: async () => process.execPath,
      async run(_binary, args, cwd) {
        const steps = parseSteps(args);
        if (steps.some(step => step.id === 'type.fonts')) {
          return JSON.stringify({ command: 'type.fonts', result: { families: ['Nanum Gothic'] } });
        }
        if (args[0] === 'info') {
          return JSON.stringify({
            width: 100, height: 100,
            layers: [
              { name: '제목', kind: 'Type', text: { text: '누리온', font: 'Nanum Gothic', sizePt: 48, ...reported } },
              { name: '배경 그림', kind: 'Pixel' },
            ],
          });
        }
        await writeFile(join(cwd, args.at(-1)!), 'PSD fixture');
        return steps.map(step => JSON.stringify({ command: step.id, result: null })).join('\n');
      },
    });
    const result = await engine.exportLayeredPsd({
      width: 100, height: 100,
      layers: [
        { name: '제목', kind: 'text', text: '누리온', font: 'Nanum Gothic', pt: 48, color: '#ffffff', baseline: [10, 20], weight: '700', raster: { path: background, center: [50, 50] } },
        { name: '배경 그림', kind: 'image', path: background },
      ],
    }, dest, new AbortController().signal);
    expect(result).toMatchObject({ ok: false, code: 'verify', detail: 'Type weight mismatch: 제목' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('layer without weight keeps identical type.create steps and omits detail', async () => {
  const root = await mkdtemp(join(tmpdir(), 'photocraft-no-weight-'));
  try {
    const background = join(root, 'background.png');
    const dest = join(root, 'panel.psd');
    await writeFile(background, 'fixture');
    let createParams: Record<string, unknown> | undefined;
    const engine = createPhotoCraft({
      platform: 'darwin',
      executable: async () => process.execPath,
      async run(_binary, args, cwd) {
        const steps = parseSteps(args);
        if (steps.some(step => step.id === 'type.fonts')) {
          return JSON.stringify({ command: 'type.fonts', result: { families: ['Nanum Gothic'] } });
        }
        if (args[0] === 'info') {
          return JSON.stringify({
            width: 100, height: 100,
            layers: [
              { name: '제목', kind: 'Type', text: { text: '누리온', font: 'Nanum Gothic' } },
              { name: '배경 그림', kind: 'Pixel' },
            ],
          });
        }
        createParams = steps.find(step => step.id === 'type.create')?.params;
        await writeFile(join(cwd, args.at(-1)!), 'PSD fixture');
        return steps.map(step => JSON.stringify({ command: step.id, result: null })).join('\n');
      },
    });
    const result = await engine.exportLayeredPsd({
      width: 100, height: 100,
      layers: [
        { name: '제목', kind: 'text', text: '누리온', font: 'Nanum Gothic', pt: 48, color: '#ffffff', baseline: [10, 20], raster: { path: background, center: [50, 50] } },
        { name: '배경 그림', kind: 'image', path: background },
      ],
    }, dest, new AbortController().signal);
    expect(createParams).toEqual({ name: '제목', text: '누리온', font: 'Nanum Gothic', size: 48, color: [1, 1, 1], x: 10, y: 20 });
    expect(Object.hasOwn(createParams!, 'weight')).toBe(false);
    expect(result).toMatchObject({ ok: true });
    if (result.ok) expect(result.detail).toBeUndefined();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('Pixel fallback layer omits weight parameter', async () => {
  const root = await mkdtemp(join(tmpdir(), 'photocraft-pixel-weight-'));
  try {
    const background = join(root, 'background.png');
    const dest = join(root, 'panel.psd');
    await writeFile(background, 'fixture');
    let recordedSteps: Array<{ id: string; params: Record<string, unknown> }> = [];
    const engine = createPhotoCraft({
      platform: 'darwin',
      executable: async () => process.execPath,
      async run(_binary, args, cwd) {
        const steps = parseSteps(args);
        if (steps.some(step => step.id === 'type.fonts')) {
          return JSON.stringify({ command: 'type.fonts', result: { families: [] } });
        }
        if (args[0] === 'info') {
          return JSON.stringify({
            width: 100, height: 100,
            layers: [
              { name: '제목', kind: 'Pixel' },
              { name: '배경 그림', kind: 'Pixel' },
            ],
          });
        }
        recordedSteps = steps;
        await writeFile(join(cwd, args.at(-1)!), 'PSD fixture');
        return steps.map(step => JSON.stringify({ command: step.id, result: null })).join('\n');
      },
    });
    const result = await engine.exportLayeredPsd({
      width: 100, height: 100,
      layers: [
        { name: '제목', kind: 'text', text: '누리온', font: 'Nanum Gothic', pt: 48, color: '#ffffff', baseline: [10, 20], weight: '700', raster: { path: background, center: [50, 50] } },
        { name: '배경 그림', kind: 'image', path: background },
      ],
    }, dest, new AbortController().signal);
    expect(recordedSteps.map(step => step.id)).toEqual(['image.imageSize', 'layer.renameLayer', 'file.placeEmbedded', 'layer.renameLayer']);
    expect(recordedSteps.some(step => Object.hasOwn(step.params, 'weight'))).toBe(false);
    expect(result).toMatchObject({ ok: true, layers: [{ name: '제목', kind: 'Pixel' }, { name: '배경 그림', kind: 'Pixel' }] });
    if (result.ok) expect(result.detail).toBeUndefined();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('skips weight check with one detail line when engine does not report weight on reopen', async () => {
  const root = await mkdtemp(join(tmpdir(), 'photocraft-weight-unreported-'));
  try {
    const background = join(root, 'background.png');
    const dest = join(root, 'panel.psd');
    await writeFile(background, 'fixture');
    let sentWeight: unknown;
    const engine = createPhotoCraft({
      platform: 'darwin',
      executable: async () => process.execPath,
      async run(_binary, args, cwd) {
        const steps = parseSteps(args);
        if (steps.some(step => step.id === 'type.fonts')) {
          return JSON.stringify({ command: 'type.fonts', result: { families: ['Nanum Gothic'] } });
        }
        if (args[0] === 'info') {
          return JSON.stringify({
            width: 100, height: 100,
            layers: [
              { name: '제목', kind: 'Type', text: { text: '누리온', font: 'Nanum Gothic', sizePt: 48 } },
              { name: '배경 그림', kind: 'Pixel' },
            ],
          });
        }
        sentWeight = steps.find(step => step.id === 'type.create')?.params.weight;
        await writeFile(join(cwd, args.at(-1)!), 'PSD fixture');
        return steps.map(step => JSON.stringify({ command: step.id, result: null })).join('\n');
      },
    });
    const result = await engine.exportLayeredPsd({
      width: 100, height: 100,
      layers: [
        { name: '제목', kind: 'text', text: '누리온', font: 'Nanum Gothic', pt: 48, color: '#ffffff', baseline: [10, 20], weight: '700', raster: { path: background, center: [50, 50] } },
        { name: '배경 그림', kind: 'image', path: background },
      ],
    }, dest, new AbortController().signal);
    expect(sentWeight).toBe(700);
    expect(result).toMatchObject({ ok: true });
    if (result.ok) {
      expect(typeof result.detail).toBe('string');
      expect(result.detail!.length).toBeGreaterThan(0);
      expect(result.detail!.includes('\n')).toBe(false);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('rejects invalid CSS weight as input error before invoking CLI', async () => {
  const root = await mkdtemp(join(tmpdir(), 'photocraft-weight-invalid-'));
  try {
    const background = join(root, 'background.png');
    await writeFile(background, 'fixture');
    let calls = 0;
    const engine = createPhotoCraft({
      platform: 'darwin',
      executable: async () => process.execPath,
      async run() { calls++; return ''; },
    });
    const result = await engine.exportLayeredPsd({
      width: 100, height: 100,
      layers: [
        { name: '제목', kind: 'text', text: '누리온', font: 'Nanum Gothic', pt: 48, color: '#ffffff', baseline: [10, 20], weight: 'extra-heavy', raster: { path: background, center: [50, 50] } },
        { name: '배경 그림', kind: 'image', path: background },
      ],
    }, join(root, 'panel.psd'), new AbortController().signal);
    expect(result).toMatchObject({ ok: false, code: 'input' });
    expect(calls).toBe(0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
