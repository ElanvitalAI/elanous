import { expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import boothPolicyYaml from '../../../graphs/policies/booth-studio.yaml';
import { boothStudioPolicy, initialStudioState, studioReducer, type BoothExportView } from '../../../apps/desktop/src/booth-studio/booth-model.js';
import { defaultBrandKit } from '../../../apps/desktop/src/booth-studio/brand-kit.js';
import { handlePropEvent, initialPropState, type PropBounds } from '../../../apps/desktop/src/booth-studio/gen3d-props.js';
import { createStudioCommandApply, registerStudioCommandApply } from '../../../apps/desktop/src/booth-studio/studio-command-apply.js';
import { createStudioCommandReceiver, createStudioWindowHandler, runStudioAppCommand, type StudioActionRequest } from '../../../apps/desktop/src/atelier-app/studio-commands.js';
import { studioMcpPolicy } from './connect.js';
import { createStudioRegistry } from './registry.js';
import { appPolicy, callStudioApp, commandFlag, studioRequestDir, studioResultPath, writeStudioJson, type StudioResult } from './app-bridge.js';

test('the shared registry exposes booth.render and matches studio-mcp.yaml commands', () => {
  const registry = createStudioRegistry();
  expect([...registry.keys()]).toEqual(studioMcpPolicy.commands);
  expect([...registry.keys()]).toEqual([
    'gen3d', 'open.in_atelier', 'booth.place', 'panel.generate', 'image', 'video', 'booth.render', 'export.psd',
  ]);
  const psd = registry.get(appPolicy.psd.command);
  expect(psd?.where).toBe('app');
  expect(psd?.title.en).toBe(appPolicy.titles.psd.en);
  expect(psd?.title.ko).toBe(appPolicy.titles.psd.ko);
  expect(psd?.validate?.({})).toBe(true);
  for (const panel of appPolicy.panels) {
    expect(psd?.validate?.({ panel })).toBe(true);
  }
  expect(psd?.validate?.({ panel: 'counter', name: 'booth-counter.psd' })).toBe(true);
  expect(psd?.validate?.({ panel: 'outside-policy-panel' })).toBe(false);
  expect(psd?.validate?.({ name: '../evil.psd' })).toBe(false);
  expect(psd?.validate?.({ name: '/tmp/evil.psd' })).toBe(false);
  expect(psd?.validate?.({ name: 'C:\\evil.psd' })).toBe(false);
  expect(psd?.validate?.({ unknown: 'key' })).toBe(false);
  const render = registry.get('booth.render');
  expect(render?.where).toBe('app');
  expect(render?.title.en).toBeTruthy();
  expect(render?.title.ko).toBeTruthy();
  expect(render?.validate?.({})).toBe(true);
  for (const view of boothPolicyYaml.export.views as string[]) {
    expect(render?.validate?.({ view })).toBe(true);
  }
  expect(render?.validate?.({ view: 'outside-policy-view' })).toBe(false);
  expect(render?.validate?.({ unknown: 'key' })).toBe(false);
});

test('the file bridge gives named installation, timeout, command and path refusals', async () => {
  const home = await mkdtemp(join(tmpdir(), 'studio-command-test-'));
  try {
    const executable = join(home, 'app');
    await writeFile(executable, '', { mode: 0o700 });
    const input = { id: 'open.in_atelier', args: { path: join(home, 'missing.glb') }, locale: 'en' } as const;
    const bridge = { home, platform: 'linux' as const, ownerExecutable: executable };
    const receive = createStudioCommandReceiver(async () => { throw new Error('Unexpected state change'); }, { home });
    expect((await callStudioApp(input, undefined, { home, platform: 'linux' })).code).toBe('atelier-not-installed');
    expect((await callStudioApp(input, undefined, {
      ...bridge, launch: async (_exe, argv) => {
        expect(argv[0]).toBe(commandFlag);
        await receive(argv[1]);
      },
    })).code).toBe('bad-path');
    expect((await callStudioApp(input, undefined, {
      ...bridge, timeoutMs: appPolicy.poll_ms, launch: async () => {},
    })).code).toBe('app-timeout');
    const dir = studioRequestDir(home);
    expect(await readdir(dir)).toEqual([]);
    await mkdir(dir, { recursive: true });
    const path = join(dir, `${randomUUID()}.json`);
    await writeStudioJson(path, { ...input, id: 'gen3d' });
    await receive(path);
    expect(JSON.parse(await readFile(studioResultPath(path), 'utf8')).code).toBe('unknown-command');
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('booth.render receiver, window handler, studio-command-apply, and runStudioAppCommand agree', async () => {
  const home = await mkdtemp(join(tmpdir(), 'studio-render-test-'));
  const saveDir = join(home, 'renders');
  try {
    const policy = boothStudioPolicy();
    let state = initialStudioState(policy);
    let props = initialPropState();
    const fixedPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    const glbBytes = Buffer.from('glTF\u0002\0\0\0\x30\0\0\0\u001c\0\0\0JSON{"asset":{"version":"2.0"}} ');
    const propPath = join(home, 'prop.glb');
    await writeFile(propPath, glbBytes);
    const renderedViews: Array<string | undefined> = [];
    const apply = createStudioCommandApply({
      policy, state: () => state, props: () => props,
      dispatch: action => { state = studioReducer(state, action, policy); },
      propAction: action => {
        const result = handlePropEvent({ type: 'booth.prop.requested', action }, props, state.dims);
        props = result.state;
        return result;
      },
      parseProp: async (): Promise<{ bounds: PropBounds; faces: number }> => ({
        bounds: { min: [0, 0, 0], max: [0.5, 0.5, 0.5] }, faces: 1,
      }),
      measureProp: model => model,
      attachProp() {},
      disposeProp() {},
      addPictures: async () => [],
      brand: () => ({ kit: defaultBrandKit(), logo: null, fontProbe: { available: () => false, supportsHangul: () => false } }),
      measure: () => 0,
      canvasBlob: async () => new Blob([fixedPng], { type: 'image/png' }),
      renderPng: async (view?: BoothExportView) => {
        renderedViews.push(view?.view);
        return new Blob([fixedPng], { type: 'image/png' });
      },
      say() {},
    });

    const ipc = new EventEmitter();
    const contents = {
      send(channel: string, id: string, request: StudioActionRequest, locale: 'en' | 'ko') {
        if (channel !== 'elanous:studio-command:run') return;
        void apply(request, locale).then(reply => ipc.emit('elanous:studio-command:reply', { sender: contents }, id, reply));
      },
    };
    const windowHandler = createStudioWindowHandler({ ipc, contents: async () => contents, saveDir });
    const receive = createStudioCommandReceiver(windowHandler, { home });

    // 1. Direct runStudioAppCommand vs file receiver for booth.render (default view + explicit view, unique filenames, 0o600).
    const directRender = await runStudioAppCommand(windowHandler, { id: 'booth.render', args: {} }, 'en');
    expect(typeof directRender.png_path).toBe('string');
    const directBytes = await readFile(directRender.png_path as string);
    expect(new Uint8Array(directBytes)).toEqual(fixedPng);
    if (process.platform !== 'win32') {
      expect((await stat(directRender.png_path as string)).mode & 0o777).toBe(0o600);
    }

    const reqDir = studioRequestDir(home);
    await mkdir(reqDir, { recursive: true });
    const renderReqPath = join(reqDir, `${randomUUID()}.json`);
    await writeStudioJson(renderReqPath, { id: 'booth.render', args: { view: 'top' }, locale: 'ko' });
    await receive(renderReqPath);
    const fileRender = JSON.parse(await readFile(studioResultPath(renderReqPath), 'utf8')) as StudioResult;
    expect(typeof fileRender.png_path).toBe('string');
    expect(fileRender.png_path).not.toBe(directRender.png_path);
    expect(new Uint8Array(await readFile(fileRender.png_path as string))).toEqual(fixedPng);
    expect(renderedViews).toEqual([policy.export.views[0], 'top']);

    // 2. Direct runStudioAppCommand vs file receiver for booth.place.
    const directPlace = await runStudioAppCommand(windowHandler, { id: 'booth.place', args: { asset: propPath, wall: 'left' } }, 'en');
    const placeReqPath = join(reqDir, `${randomUUID()}.json`);
    await writeStudioJson(placeReqPath, { id: 'booth.place', args: { asset: propPath, wall: 'left' }, locale: 'en' });
    await receive(placeReqPath);
    const filePlace = JSON.parse(await readFile(studioResultPath(placeReqPath), 'utf8')) as StudioResult;
    expect(filePlace).toEqual(JSON.parse(JSON.stringify(directPlace)));

    // 3. Invalid view or unknown key refused before handler.
    expect((await runStudioAppCommand(windowHandler, { id: 'booth.render', args: { view: 'invalid' } }, 'ko')).code).toBe('bad-arguments');
    expect((await runStudioAppCommand(windowHandler, { id: 'booth.render', args: { extra: true } }, 'en')).code).toBe('bad-arguments');

    // 4. Reply without PNG or wrong PNG type becomes bad-arguments.
    for (const badReply of [{}, { png: 'not-bytes' }, { png: new Uint8Array(0) }]) {
      const badIpc = new EventEmitter();
      const badContents = {
        send(_channel: string, id: string) {
          badIpc.emit('elanous:studio-command:reply', { sender: badContents }, id, badReply);
        },
      };
      const badHandler = createStudioWindowHandler({ ipc: badIpc, contents: async () => badContents, saveDir });
      const res = await runStudioAppCommand(badHandler, { id: 'booth.render', args: {} }, 'en');
      expect(res.code).toBe('bad-arguments');
    }

    // 5. Aborting a waiting window handler rejects immediately and detaches its reply listener.
    const hangIpc = new EventEmitter();
    let contentsCalls = 0;
    const hangContents = { send() {} };
    const hangHandler = createStudioWindowHandler({
      ipc: hangIpc,
      contents: async () => { contentsCalls++; return hangContents; },
      saveDir,
    });
    const abortCtrl = new AbortController();
    const pending = runStudioAppCommand(hangHandler, { id: 'booth.render', args: {} }, 'en', undefined, abortCtrl.signal);
    abortCtrl.abort();
    await expect(pending).rejects.toThrow();
    expect(hangIpc.listenerCount('elanous:studio-command:reply')).toBe(0);
    const beforePreAborted = contentsCalls;
    await expect(runStudioAppCommand(hangHandler, { id: 'booth.render', args: {} }, 'en', undefined, AbortSignal.abort())).rejects.toThrow();
    expect(contentsCalls).toBe(beforePreAborted);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('booth.render while exporting is refused with app-busy without overlapping renderPng', async () => {
  const home = await mkdtemp(join(tmpdir(), 'studio-render-busy-'));
  const saveDir = join(home, 'renders');
  let releaseRender: (() => void) | undefined;
  try {
    const policy = boothStudioPolicy();
    const state = initialStudioState(policy);
    const props = initialPropState();
    const fixedPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    let uiExporting = true;
    let activeRenders = 0;
    let maxConcurrent = 0;
    let totalRenders = 0;
    let enterRender!: () => void;
    let holdNext = false;

    const apply = createStudioCommandApply({
      policy, state: () => state, props: () => props,
      dispatch() {},
      propAction: action => handlePropEvent({ type: 'booth.prop.requested', action }, props, state.dims),
      parseProp: async (): Promise<{ bounds: PropBounds; faces: number }> => ({ bounds: { min: [0, 0, 0], max: [0.5, 0.5, 0.5] }, faces: 1 }),
      measureProp: model => model,
      attachProp() {},
      disposeProp() {},
      addPictures: async () => [],
      brand: () => ({ kit: defaultBrandKit(), logo: null, fontProbe: { available: () => false, supportsHangul: () => false } }),
      measure: () => 0,
      canvasBlob: async () => new Blob([fixedPng], { type: 'image/png' }),
      isExporting: () => uiExporting,
      renderPng: async () => {
        totalRenders++;
        activeRenders++;
        maxConcurrent = Math.max(maxConcurrent, activeRenders);
        try {
          if (holdNext) {
            holdNext = false;
            enterRender();
            await new Promise<void>(resolve => { releaseRender = resolve; });
          }
          return new Blob([fixedPng], { type: 'image/png' });
        } finally {
          activeRenders--;
        }
      },
      say() {},
    });

    const ipc = new EventEmitter();
    const contents = {
      send(channel: string, id: string, request: StudioActionRequest, locale: 'en' | 'ko') {
        if (channel !== 'elanous:studio-command:run') return;
        void apply(request, locale).then(reply => ipc.emit('elanous:studio-command:reply', { sender: contents }, id, reply));
      },
    };
    const windowHandler = createStudioWindowHandler({ ipc, contents: async () => contents, saveDir });

    // 1. While UI export is in progress (exporting === true), booth.render is refused with policy app-busy text without calling renderPng.
    const refusedKo = await runStudioAppCommand(windowHandler, { id: 'booth.render', args: {} }, 'ko');
    const refusedEn = await runStudioAppCommand(windowHandler, { id: 'booth.render', args: {} }, 'en');
    expect(refusedKo.code).toBe('app-busy');
    expect(refusedKo.message).toBe((appPolicy.refusals as Record<string, { ko: string; en: string }>)['app-busy'].ko);
    expect(refusedEn.code).toBe('app-busy');
    expect(refusedEn.message).toBe((appPolicy.refusals as Record<string, { ko: string; en: string }>)['app-busy'].en);
    expect(totalRenders).toBe(0);

    // 2. While one booth.render is running, a second concurrent booth.render is refused without overlapping renderPng.
    uiExporting = false;
    holdNext = true;
    const entered = new Promise<void>(resolve => { enterRender = resolve; });
    const first = runStudioAppCommand(windowHandler, { id: 'booth.render', args: {} }, 'en');
    await entered;
    const second = await runStudioAppCommand(windowHandler, { id: 'booth.render', args: {} }, 'en');
    expect(second.code).toBe('app-busy');
    expect(second.message).toBe((appPolicy.refusals as Record<string, { ko: string; en: string }>)['app-busy'].en);
    expect(maxConcurrent).toBe(1);
    releaseRender?.();
    const firstResult = await first;
    expect(typeof firstResult.png_path).toBe('string');

    // 3. After the in-flight render finishes, the next booth.render succeeds.
    const third = await runStudioAppCommand(windowHandler, { id: 'booth.render', args: {} }, 'en');
    expect(typeof third.png_path).toBe('string');
    expect(totalRenders).toBe(2);
    expect(maxConcurrent).toBe(1);

    // 4. renderer.ts wires exporting state into registerStudioCommandApply without altering renderPng body.
    const rendererSource = await readFile(join(import.meta.dir, '../../../apps/desktop/src/booth-studio/renderer.ts'), 'utf8');
    expect(rendererSource).toMatch(/registerStudioCommandApply\([^;]*?isExporting:\s*\(\)\s*=>\s*exporting/u);
  } finally {
    releaseRender?.();
    await rm(home, { recursive: true, force: true });
  }
});

test('timeout sends cancel to the renderer for the pending request', async () => {
  const home = await mkdtemp(join(tmpdir(), 'studio-timeout-cancel-'));
  const saveDir = join(home, 'renders');
  const picPath = join(home, 'photo.png');
  const fixedPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
  await writeFile(picPath, fixedPng);

  const policy = boothStudioPolicy();
  let state = initialStudioState(policy);
  let props = initialPropState();
  let releaseImport!: () => void;
  const importGate = new Promise<void>(resolve => { releaseImport = resolve; });
  const sentIds: string[] = [];
  const cancelledIds: string[] = [];
  const lateReplies: Array<{ id: string; result: unknown }> = [];

  const ipc = new EventEmitter();
  const contents = {
    send(channel: string, ...args: unknown[]) {
      if (channel === 'elanous:studio-command:run') sentIds.push(args[0] as string);
      if (channel === 'elanous:studio-command:cancel') cancelledIds.push(args[0] as string);
      ipc.emit(channel, ...args);
    },
  };
  const bridge = {
    onStudioCommand(cb: (id: string, req: StudioActionRequest, locale: 'en' | 'ko') => void) {
      ipc.on('elanous:studio-command:run', cb);
    },
    onStudioCommandCancel(cb: (id: string) => void) {
      ipc.on('elanous:studio-command:cancel', cb);
    },
    replyStudioCommand(id: string, result: Record<string, unknown>) {
      lateReplies.push({ id, result });
      ipc.emit('elanous:studio-command:reply', { sender: contents }, id, result);
    },
  };
  registerStudioCommandApply(bridge, {
    policy,
    state: () => state,
    props: () => props,
    dispatch: action => { state = studioReducer(state, action, policy); },
    propAction: action => {
      const res = handlePropEvent({ type: 'booth.prop.requested', action }, props, state.dims);
      props = res.state;
      return res;
    },
    parseProp: async (): Promise<{ bounds: PropBounds; faces: number }> => ({ bounds: { min: [0, 0, 0], max: [0.5, 0.5, 0.5] }, faces: 1 }),
    measureProp: model => model,
    attachProp() {},
    disposeProp() {},
    addPictures: async (files: readonly File[], signal?: AbortSignal) => {
      await importGate;
      if (signal?.aborted) return [];
      const id = `a${state.assets.length + 1}`;
      state = studioReducer(state, {
        type: 'add-asset',
        asset: { id, name: files[0]!.name, widthPx: 100, heightPx: 100 },
      }, policy);
      return [id];
    },
    brand: () => ({ kit: defaultBrandKit(), logo: null, fontProbe: { available: () => false, supportsHangul: () => false } }),
    measure: () => 0,
    canvasBlob: async () => new Blob([fixedPng], { type: 'image/png' }),
    say() {},
  });

  try {
    const handler = createStudioWindowHandler({
      ipc,
      contents: async () => contents,
      saveDir,
      timeoutMs: appPolicy.poll_ms,
    });
    const result = await runStudioAppCommand(handler, { id: 'open.in_atelier', args: { path: picPath } }, 'ko');
    expect(result.code).toBe('app-timeout');
    expect(result.message).toBe(appPolicy.refusals['app-timeout'].ko);
    expect(sentIds).toHaveLength(1);
    expect(cancelledIds).toEqual(sentIds);
    expect(ipc.listenerCount('elanous:studio-command:reply')).toBe(0);

    releaseImport();
    await delay(appPolicy.poll_ms);
    expect(state.assets).toHaveLength(0);
    expect(lateReplies).toHaveLength(0);

    // Timeout before contents() resolves must not emit a spurious cancel.
    const neverContentsHandler = createStudioWindowHandler({
      ipc,
      contents: () => new Promise(() => {}),
      saveDir,
      timeoutMs: appPolicy.poll_ms,
    });
    const earlyTimeout = await runStudioAppCommand(neverContentsHandler, { id: 'open.in_atelier', args: { path: picPath } }, 'en');
    expect(earlyTimeout.code).toBe('app-timeout');
    expect(cancelledIds).toEqual(sentIds);
  } finally {
    releaseImport();
    await rm(home, { recursive: true, force: true });
  }
});

test('export.psd writes 8BPS PSD into caller work folder with -1/-2 collision suffixes and returns app-timeout on abort', async () => {
  const home = await mkdtemp(join(tmpdir(), 'studio-export-psd-bridge-'));
  const workDir = join(home, 'work');
  const saveDir = join(home, 'save');
  await mkdir(workDir, { recursive: true });
  try {
    const executable = join(home, 'app');
    await writeFile(executable, '', { mode: 0o700 });
    const fakePsd = Buffer.alloc(32);
    fakePsd.write('8BPS', 0, 'ascii');
    fakePsd.writeUInt16BE(1, 4);
    const psdBytes = new Uint8Array(fakePsd);

    const ipc = new EventEmitter();
    let hold = false;
    let enteredResolve!: () => void;
    let entered = new Promise<void>(resolve => { enteredResolve = resolve; });
    let release!: () => void;
    let gate = new Promise<void>(resolve => { release = resolve; });
    const contents = {
      send(channel: string, id: string, request: StudioActionRequest) {
        if (channel !== 'elanous:studio-command:run' || request.kind !== 'psd') return;
        const reply = () => ipc.emit('elanous:studio-command:reply', { sender: contents }, id, {
          panel_id: request.panel ?? 'counter', psd: psdBytes,
        });
        if (!hold) { reply(); return; }
        hold = false;
        enteredResolve();
        void gate.then(reply);
      },
    };
    const windowHandler = createStudioWindowHandler({ ipc, contents: async () => contents, saveDir });
    const receive = createStudioCommandReceiver(windowHandler, { home });
    const registry = createStudioRegistry();
    const exportPsd = registry.get(appPolicy.psd.command)!;
    const ctx = {
      cwd: workDir,
      locale: 'en' as const,
      runner: { run: async () => { throw new Error('unexpected'); } },
      appBridge: {
        home, platform: 'linux' as const, ownerExecutable: executable,
        launch: async (_exe: string, argv: string[]) => { await receive(argv[1]!); },
      },
    };

    // Unsafe names are refused before launching the app and write nothing.
    expect((await exportPsd.run(ctx, { name: '../escape.psd' })).code).toBe('bad-arguments');
    expect((await exportPsd.run(ctx, { name: '/abs/escape.psd' })).code).toBe('bad-arguments');
    expect(await readdir(workDir)).toEqual([]);

    // Valid exports write to workDir with wx and append -1, -2 on collision.
    const first = await exportPsd.run(ctx, { panel: 'counter', name: 'panel.psd' });
    const second = await exportPsd.run(ctx, { panel: 'counter', name: 'panel.psd' });
    const third = await exportPsd.run(ctx, { panel: 'counter', name: 'panel' });
    expect(first.psd_path).toBe(join(workDir, 'panel.psd'));
    expect(second.psd_path).toBe(join(workDir, 'panel-1.psd'));
    expect(third.psd_path).toBe(join(workDir, 'panel-2.psd'));
    expect(new Uint8Array(await readFile(first.psd_path as string))).toEqual(psdBytes);
    if (process.platform !== 'win32') {
      expect((await stat(first.psd_path as string)).mode & 0o777).toBe(0o600);
    }

    // Aborting mid-export returns app-timeout and writes 0 files into the abort workDir.
    const abortDir = join(home, 'abort-work');
    await mkdir(abortDir, { recursive: true });
    hold = true;
    entered = new Promise<void>(resolve => { enteredResolve = resolve; });
    gate = new Promise<void>(resolve => { release = resolve; });
    const ctrl = new AbortController();
    const pending = exportPsd.run({
      ...ctx,
      cwd: abortDir,
      signal: ctrl.signal,
      appBridge: {
        ...ctx.appBridge,
        launch: async (_exe, argv) => { void receive(argv[1]!); },
      },
    }, { panel: 'counter', name: 'aborted.psd' });
    await entered;
    ctrl.abort();
    const aborted = await pending;
    expect(aborted.code).toBe('app-timeout');
    expect(aborted.message).toBe(appPolicy.refusals['app-timeout'].en);
    release();
    await delay(appPolicy.poll_ms);
    expect(await readdir(abortDir)).toEqual([]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('export.psd refuses Windows forbidden characters, trailing dots/spaces, and reserved device names before launching the app', async () => {
  const home = await mkdtemp(join(tmpdir(), 'studio-export-psd-names-'));
  const workDir = join(home, 'work');
  await mkdir(workDir, { recursive: true });
  try {
    const executable = join(home, 'app');
    await writeFile(executable, '', { mode: 0o700 });
    let launchCalls = 0;
    const registry = createStudioRegistry();
    const exportPsd = registry.get(appPolicy.psd.command)!;
    const ctx = {
      cwd: workDir,
      locale: 'en' as const,
      runner: { run: async () => { throw new Error('unexpected'); } },
      appBridge: {
        home,
        platform: 'linux' as const,
        ownerExecutable: executable,
        launch: async () => { launchCalls++; },
      },
    };

    const forbiddenChars = ['?', '*', '<', '>', '"', '|', ':'];
    for (const ch of forbiddenChars) {
      const name = `panel${ch}.psd`;
      expect(exportPsd.validate?.({ name })).toBe(false);
      const res = await exportPsd.run(ctx, { name });
      expect(res.code).toBe('bad-arguments');
    }

    const trailingDotOrSpace = ['panel.', 'panel.psd.', 'panel ', 'panel.psd ', 'panel .psd', 'panel..psd'];
    for (const name of trailingDotOrSpace) {
      expect(exportPsd.validate?.({ name })).toBe(false);
      const res = await exportPsd.run(ctx, { name });
      expect(res.code).toBe('bad-arguments');
    }

    const reservedNames = [
      'CON', 'PRN', 'AUX', 'NUL',
      'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
      'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
    ];
    for (const base of reservedNames) {
      for (const variant of [base, base.toLowerCase(), `${base}.psd`, `${base.toLowerCase()}.psd`, `${base}.extra.psd`]) {
        expect(exportPsd.validate?.({ name: variant })).toBe(false);
        const res = await exportPsd.run(ctx, { name: variant });
        expect(res.code).toBe('bad-arguments');
      }
    }

    for (const valid of ['nurion-panel.psd', 'console.psd', 'com10.psd', 'lpt0.psd', 'panel_v1.2.psd', '누리온 전시.psd']) {
      expect(exportPsd.validate?.({ name: valid })).toBe(true);
    }

    expect(launchCalls).toBe(0);
    expect(await readdir(workDir)).toEqual([]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('export.psd leaves 0 files in workDir when PSD write fails mid-way (ENOSPC)', async () => {
  const home = await mkdtemp(join(tmpdir(), 'studio-export-psd-enospc-'));
  const workDir = join(home, 'work');
  const saveDir = join(home, 'save');
  await mkdir(workDir, { recursive: true });
  try {
    const fakePsd = Buffer.alloc(32);
    fakePsd.write('8BPS', 0, 'ascii');
    fakePsd.writeUInt16BE(1, 4);
    const psdBytes = new Uint8Array(fakePsd);

    const ipc = new EventEmitter();
    const contents = {
      send(channel: string, id: string, request: StudioActionRequest) {
        if (channel !== 'elanous:studio-command:run' || request.kind !== 'psd') return;
        ipc.emit('elanous:studio-command:reply', { sender: contents }, id, {
          panel_id: request.panel ?? 'counter', psd: psdBytes,
        });
      },
    };
    const windowHandler = createStudioWindowHandler({
      ipc,
      contents: async () => contents,
      saveDir,
      writePsdFile: async (path, bytes) => {
        // Simulate a partial write followed by ENOSPC.
        await writeFile(path, bytes.subarray(0, 8), { flag: 'wx', mode: 0o600 });
        throw Object.assign(new Error('No space left on device'), { code: 'ENOSPC' });
      },
    });

    const result = await runStudioAppCommand(
      windowHandler,
      { id: appPolicy.psd.command, args: { panel: 'counter', name: 'partial.psd' }, cwd: workDir },
      'en',
    );
    expect(result.code).toBe('save');
    expect(await readdir(workDir)).toEqual([]);

    // Pre-existing files remain untouched when a colliding export fails mid-write.
    const existingPath = join(workDir, 'existing.psd');
    const original = Buffer.from('original-psd-bytes');
    await writeFile(existingPath, original);
    const colliding = await runStudioAppCommand(
      windowHandler,
      { id: appPolicy.psd.command, args: { panel: 'counter', name: 'existing.psd' }, cwd: workDir },
      'en',
    );
    expect(colliding.code).toBe('save');
    expect(await readdir(workDir)).toEqual(['existing.psd']);
    expect(await readFile(existingPath)).toEqual(original);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
