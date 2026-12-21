import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import policy from '../../../../graphs/policies/atelier-product.yaml';
import pickPack from '../../../../graphs/policies/provider-pick.yaml';
import higgsfieldPack from '../../../../graphs/policies/higgsfield.yaml';
import { createClassCodeSession } from '../../../../apps/desktop/src/atelier-app/first-run.js';
import { atelierKeyRefs, createEngineSettings, createHiggsfieldKeyCheck } from '../../../../apps/desktop/src/atelier-app/settings-window.js';
import { mountSettings } from '../../../../apps/desktop/src/atelier-app/settings-renderer.js';
import { createSafeStorageKeyStore } from '../../../../apps/desktop/src/atelier-app/key-store-safe-storage.js';
import { adoptSeat } from '../../../kit/compute-grant/client.js';
import { initialStudioState } from '../../../../apps/desktop/src/booth-studio/booth-model.js';
import { handleGen3dGenerate } from '../../../../apps/desktop/src/booth-studio/gen3d-progress.js';
import { handleGen3dStart } from '../../../../apps/desktop/src/booth-studio/gen3d-main.js';
import { selectTourEngine } from '../../../../apps/desktop/src/booth-studio/booth-studio-window.js';
import gpuPolicy from '../../../../graphs/policies/runpod-mcp-gpu.yaml';
import pack from '../../../../graphs/policies/booth-studio-gen3d.yaml';
import { fixtureGlb } from './atelier-engine-runpod.js';
import { parseProviderPickPolicy } from '../../../kit/provider-pick/model.js';
import { resolve } from '../../../kit/provider-pick/resolve.js';
import type { SimWorldScenario } from '../types.js';

function cleanFiles(dir: string, secrets: readonly string[]): boolean {
  return readdirSync(dir, { withFileTypes: true }).every(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return cleanFiles(path, secrets);
    const bytes = readFileSync(path);
    return secrets.every(key => !bytes.includes(key));
  });
}

// SIM-RUNNER-WALL-CAP: the settings renderer reads `state.codex` since #46616; a fixture without it threw inside
// render(), the rows observer never fired and the scene awaited forever (12-16 · 4 runners spinning 1h+ per gate slot).
const codexFixture = { state: 'disconnected', message: '', commands: [] as string[] };
/** A DOM wait that cannot hang the scene: past `ms` it rejects with the step name, so the check turns RED instead. */
async function within<T>(promise: Promise<T>, step: string, ms = 10_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${step} did not settle in ${ms}ms`)), ms); });
  try { return await Promise.race([promise, late]); } finally { clearTimeout(timer); }
}

async function switchTabsVisibility(): Promise<boolean> {
  const html = readFileSync(new URL('../../../../apps/desktop/src/atelier-app/settings.html', import.meta.url), 'utf8');
  const { window } = new JSDOM(html, { runScripts: 'outside-only' });
  try {
    const doc = window.document;
    const state = {
      engines: [],
      rows: [{ provider: 'meshy', status: 'disconnected', editable: true }],
      codes: [],
      codex: codexFixture,
      fallback: { own_key: true, wall_photo: true, render_png: true, offline: true },
    };
    Object.assign(window, { elanousGrant: { async accept() { return { state }; } } });
    const mounted = Promise.withResolvers<void>();
    const observer = new window.MutationObserver(() => { observer.disconnect(); mounted.resolve(); });
    observer.observe(doc.getElementById('rows')!, { childList: true });
    window.eval(`(${mountSettings.toString()})({"settings.engines":"Engines","settings.credits":"Credits"}, "", "")`);
    await within(mounted.promise, 'settings mount');

    const isHidden = (id: string): boolean => Boolean(doc.getElementById(id)!.hidden);
    const onEngines = (): boolean => !isHidden('description')
      && !isHidden('now')
      && !isHidden('accounts')
      && !isHidden('fallback')
      && isHidden('codes');
    const onCredits = (): boolean => isHidden('description')
      && isHidden('now')
      && isHidden('accounts')
      && isHidden('fallback')
      && !isHidden('codes');

    const initial = onEngines();
    doc.querySelector<HTMLButtonElement>('#nav button[data-tab="credits"]')!.click();
    const credits = onCredits();
    doc.querySelector<HTMLButtonElement>('#nav button[data-tab="engines"]')!.click();
    const returned = onEngines();
    return initial && credits && returned;
  } finally {
    window.close();
  }
}

async function seatBadgesAcrossRefreshMutation(
  baseDir: string,
  keys: ReturnType<typeof createSafeStorageKeyStore>,
  jobs: readonly string[],
  until: string,
  now: () => number,
): Promise<boolean> {
  const raceDir = join(baseDir, 'seat-race');
  mkdirSync(raceDir, { recursive: true });
  const gate = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  let inFlight = 0;
  const raceCodes = createClassCodeSession({
    userData: raceDir, home: raceDir, locale: 'en',
    fetch: async (input, init) => {
      const url = String(input);
      if (url.endsWith('/v1/grant/release')) return Response.json({ ok: true });
      const auth = new Headers(init?.headers).get('authorization');
      if (++inFlight === 2) entered.resolve();
      await gate.promise;
      if (auth === 'Bearer race-token-a') return Response.json({ badge: { from: 'Class A', jobs, until, left: '$1.00' } });
      if (auth === 'Bearer race-token-b') return Response.json({ badge: { from: 'Class B', jobs, until, left: '$2.50' } });
      return new Response(null, { status: 404 });
    },
  });
  const raceSettings = createEngineSettings({ keys, codes: raceCodes, userData: raceDir, now });
  await adoptSeat({
    relay: 'https://relay.example.invalid', grant: 'race-grant-a', seat: 'race-seat-a', token: 'race-token-a',
    from: 'Class A', jobs: [...jobs], until, redeemedAt: new Date(now()).toISOString(),
  }, raceCodes.seatsPath);
  await adoptSeat({
    relay: 'https://relay.example.invalid', grant: 'race-grant-b', seat: 'race-seat-b', token: 'race-token-b',
    from: 'Class B', jobs: [...jobs], until, redeemedAt: new Date(now()).toISOString(),
  }, raceCodes.seatsPath);
  const refreshing = raceSettings.refreshSeats();
  await within(entered.promise, 'two badge refreshes in flight');
  const removed = await raceCodes.remove('race-seat-a');
  await adoptSeat({
    relay: 'https://relay.example.invalid', grant: 'race-grant-c', seat: 'race-seat-c', token: 'race-token-c',
    from: 'Class C', jobs: [...jobs], until, redeemedAt: new Date(now()).toISOString(),
  }, raceCodes.seatsPath);
  gate.resolve();
  await refreshing;
  const snap = await raceSettings.snapshot();
  const seatB = snap.codes.find(code => code.grant === 'race-seat-b');
  const seatC = snap.codes.find(code => code.grant === 'race-seat-c');
  return removed.ok
    && snap.codes.length === 2
    && seatB?.left === '$2.50' && seatB.state === 'active'
    && seatC?.left === undefined && seatC?.state === undefined;
}

export async function saveWhileBusy(): Promise<boolean> {
  const html = readFileSync(new URL('../../../../apps/desktop/src/atelier-app/settings.html', import.meta.url), 'utf8');
  const { window } = new JSDOM(html, { runScripts: 'outside-only' });
  try {
    const refreshStarted = Promise.withResolvers<void>();
    const refresh = Promise.withResolvers<void>();
    const saved = Promise.withResolvers<string | null>();
    const drained = Promise.withResolvers<void>();
    const doc = window.document;
    let phase: 'init' | 'busy' | 'drain' = 'init';
    let saveSeen = false;
    const state = { engines: [], rows: [{ provider: 'meshy', status: 'disconnected', editable: true }], codes: [], codex: codexFixture, fallback: {} };
    Object.assign(window.HTMLDialogElement.prototype, {
      showModal() {},
      close(this: HTMLDialogElement) { this.dispatchEvent(new window.Event('close')); },
    });
    Object.assign(window, { elanousGrant: { async accept(command: string, input: string | null) {
      const { action } = JSON.parse(command);
      if (action === 'save') {
        saveSeen = true;
        saved.resolve(input);
        return { message: 'saved', state };
      }
      if (phase === 'init') {
        phase = 'busy';
        return { state };
      }
      if (phase === 'busy') {
        phase = 'drain';
        refreshStarted.resolve();
        await refresh.promise;
        return { state };
      }
      drained.resolve();
      return {};
    } } });
    const mounted = Promise.withResolvers<void>();
    const observer = new window.MutationObserver(() => { observer.disconnect(); mounted.resolve(); });
    observer.observe(doc.getElementById('rows')!, { childList: true });
    window.eval(`(${mountSettings.toString()})({"settings.save":"Add","settings.saving":"Saving…","settings.saved":"Saved"}, "", "")`);
    await within(mounted.promise, 'settings mount');

    window.dispatchEvent(new window.Event('focus'));
    await within(refreshStarted.promise, 'refresh start');

    doc.querySelector<HTMLButtonElement>('#rows button')!.click();
    doc.querySelector<HTMLInputElement>('#secret')!.value = 'queue-fixture';
    doc.querySelector('#key-form')!.dispatchEvent(new window.Event('submit', { cancelable: true }));
    const saving = doc.getElementById('message')!.textContent === 'Saving…';
    const queuedWhileBusy = !saveSeen;

    // Queue a trailing refresh behind the save; it enters accept only after save finishes updating the DOM.
    window.dispatchEvent(new window.Event('focus'));
    refresh.resolve();
    await within(drained.promise, 'trailing refresh');
    const value = saveSeen ? await within(saved.promise, 'save') : null;
    return saving && queuedWhileBusy && value === 'queue-fixture' && doc.getElementById('message')!.textContent === 'Saved';
  } finally {
    window.close();
  }
}

/** Exercise real vault writes through the renderer, including an overlapping submission. */
async function saveEdges(baseDir: string): Promise<{ failed: boolean; concurrent: boolean }> {
  const root = join(baseDir, 'save-edges');
  mkdirSync(root);
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value),
    decryptString: (value: Buffer) => value.toString(),
  };
  const keys = createSafeStorageKeyStore(join(root, 'vault'), storage);
  const ref = atelierKeyRefs.get('meshy')!;
  await keys.set(ref, 'previous');
  // NAME_MAX is 255 bytes. This vault is readable, but its UUID-suffixed temporary sibling
  // cannot be created, even under a SimKit sandbox that can override directory permissions.
  const longPath = join(root, 'v'.repeat(255));
  copyFileSync(join(root, 'vault'), longPath);
  const blocked = createSafeStorageKeyStore(longPath, storage);
  const blockedSettings = createEngineSettings({ userData: root, keys: blocked });
  const settings = createEngineSettings({ userData: root, keys });
  const html = readFileSync(new URL('../../../../apps/desktop/src/atelier-app/settings.html', import.meta.url), 'utf8');
  const { window } = new JSDOM(html, { runScripts: 'outside-only' });
  const state = { engines: [], rows: [{ provider: 'meshy', status: 'disconnected', editable: true }], codes: [], codex: codexFixture, fallback: {} };
  const entered = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const failedDone = Promise.withResolvers<void>();
  const savesDone = Promise.withResolvers<void>();
  const seen: string[] = [];
  let failing = true;
  Object.assign(window.HTMLDialogElement.prototype, { showModal() {}, close(this: HTMLDialogElement) { this.dispatchEvent(new window.Event('close')); } });
  Object.assign(window, { elanousGrant: { async accept(command: string, input: string | null) {
    const { action, name } = JSON.parse(command);
    if (action !== 'save') return { state };
    if (failing) {
      const message = await blockedSettings.act(action, name, input);
      queueMicrotask(() => failedDone.resolve());
      return { message };
    }
    seen.push(input!);
    if (seen.length === 1) { entered.resolve(); await gate.promise; }
    const message = await settings.act(action, name, input);
    if (seen.length === 2) queueMicrotask(() => savesDone.resolve());
    return { message };
  } } });
  const doc = window.document;
  const mounted = Promise.withResolvers<void>();
  const observer = new window.MutationObserver(() => { observer.disconnect(); mounted.resolve(); });
  observer.observe(doc.getElementById('rows')!, { childList: true });
  const submit = (value: string) => {
    doc.querySelector<HTMLButtonElement>('#rows button')!.click();
    doc.querySelector<HTMLInputElement>('#secret')!.value = value;
    doc.querySelector('#key-form')!.dispatchEvent(new window.Event('submit', { cancelable: true }));
  };
  try {
    window.eval(`(${mountSettings.toString()})({"settings.save":"Add","settings.saving":"Saving","settings.saved":"Saved","settings.failed":"Failed"}, "", "")`);
    await within(mounted.promise, 'save edges mount');
    submit('rejected');
    await within(failedDone.promise, 'failed save');
    await new Promise(resolve => setTimeout(resolve, 0));
    const failed = doc.getElementById('message')!.textContent === 'Failed'
      && doc.querySelector<HTMLInputElement>('#secret')!.value === '' && await blocked.get(ref) === 'previous';
    failing = false;
    submit('first');
    await within(entered.promise, 'first save entered');
    submit('second');
    const queued = seen.length === 1 && doc.getElementById('message')!.textContent === 'Saving';
    gate.resolve();
    await within(savesDone.promise, 'concurrent saves');
    await new Promise(resolve => setTimeout(resolve, 0));
    return { failed, concurrent: queued && seen.join(',') === 'first,second'
      && await keys.get(ref) === 'second' && doc.getElementById('message')!.textContent === 'Saved' };
  } finally { gate.resolve(); window.close(); }
}

async function enterKey(settings: ReturnType<typeof createEngineSettings>, provider: string, value: string) {
  const html = readFileSync(new URL('../../../../apps/desktop/src/atelier-app/settings.html', import.meta.url), 'utf8');
  const { window } = new JSDOM(html, { runScripts: 'outside-only' });
  const doc = window.document;
  const rows = doc.getElementById('rows')!;
  const rendered = () => new Promise<void>(resolve => {
    const observer = new window.MutationObserver(() => { observer.disconnect(); resolve(); });
    observer.observe(rows, { childList: true });
  });
  try {
    Object.assign(window.HTMLDialogElement.prototype, { showModal() {}, close() {} });
    Object.assign(window, { elanousGrant: { async accept(command: string, input: string | null) {
      const { action, name } = JSON.parse(command);
      const message = action === 'save' ? await settings.act(action, name, input) : undefined;
      return { message, state: await settings.snapshot() };
    } } });
    const ready = rendered();
    window.eval(`(${mountSettings.toString()})({"settings.${provider}":"${provider}","settings.saved":"Saved"}, "", "")`);
    await within(ready, 'key rows');
    const row = Array.from(rows.children).find(item => item.querySelector('strong')?.textContent === provider);
    row!.querySelector<HTMLButtonElement>('button')!.click();
    const input = doc.querySelector<HTMLInputElement>('#secret')!;
    input.value = value;
    const saved = rendered();
    doc.querySelector('#key-form')!.dispatchEvent(new window.Event('submit', { cancelable: true }));
    await within(saved, 'save from settings');
    return !input.value && !doc.body.innerHTML.includes(value) && doc.getElementById('message')!.textContent === 'Saved';
  } finally { window.close(); }
}

function scene(edges: boolean): SimWorldScenario {
  return {
    id: edges ? 'ATELIER-BYOK-KEYS-EDGES' : 'ATELIER-BYOK-KEYS',
    title: edges ? 'Engine settings: expiry, deletion and refusal' : 'Engine settings: encrypted BYOK and generation',
    async run(ctx) {
      const userData = mkdtempSync(join(tmpdir(), 'atelier-byok-'));
      const project = join(userData, 'project');
      const logPath = join(userData, 'engine.log');
      const meshyKey = `test-meshy-key-${ctx.seed}-wxyz`;
      const videoKey = `test-video-key-${ctx.seed}-abcd`;
      const path = join(userData, policy.byok.vault_file);
      const pad = createHash('sha256').update(userData).digest();
      const transform = (bytes: Buffer) => Buffer.from(bytes.map((byte, index) => byte ^ pad[index % pad.length]!));
      let available = true;
      let expired = false;
      let lookedUpKey = false;
      const storage = {
        isEncryptionAvailable: () => available,
        encryptString: (value: string) => transform(Buffer.from(value)),
        decryptString: transform,
      };
      const until = '2099-01-01T00:00:00Z';
      const now = () => Date.parse(expired ? until : '2098-12-31T00:00:00Z');
      const keys = createSafeStorageKeyStore(path, {
        ...storage, decryptString: value => storage.decryptString(value).toString(),
      }, atelierKeyRefs);
      const pickPolicy = parseProviderPickPolicy(pickPack);
      const jobs = pickPolicy.capabilities.gen3d!.providers.find(provider => provider.id === 'runpod')!.seatJobs;
      const codes = createClassCodeSession({
        userData, home: userData, locale: 'en',
        fetch: async () => expired
          ? Response.json({ error: { code: 'grant-expired' } }, { status: 403 })
          : Response.json({ badge: { from: 'Class fixture', jobs, until, left: '$1.00' } }),
      });
      const logs: unknown[] = [];
      let rejectVideoKey = false;
      let videoCalls = 0;
      const renderedVideo = edges ? undefined : spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=64x64:rate=10',
        '-t', '2', '-c:v', 'mpeg4', '-movflags', 'frag_keyframe+empty_moov', '-frag_duration', '500000',
        '-f', 'mp4', 'pipe:1'], { maxBuffer: 1024 * 1024 });
      if (renderedVideo && renderedVideo.status !== 0) throw new Error('video fixture generation failed (ffmpeg required)');
      const videoTransport = async (url: URL, init: RequestInit) => {
        if (url.pathname === higgsfieldPack.estimatePath) {
          if (new Headers(init.headers).get('Authorization') !== `Key ${videoKey}` || rejectVideoKey) {
            return Response.json({ message: videoKey }, { status: 401 });
          }
          return Response.json({ usd: '0' });
        }
        if (url.pathname === higgsfieldPack.uploadPath && new Headers(init.headers).get('Authorization') === `Key ${videoKey}`) {
          return Response.json({ upload_url: 'https://fixture.invalid/upload', public_url: 'https://fixture.invalid/photo' });
        }
        if (url.pathname === '/upload' && init.method === 'PUT' && !new Headers(init.headers).has('authorization')) return new Response();
        if (url.pathname === higgsfieldPack.video.path && new Headers(init.headers).get('Authorization') === `Key ${videoKey}`) {
          videoCalls++;
          return Response.json({ status: 'completed', video: { url: 'https://fixture.invalid/video' } });
        }
        if (url.href === 'https://fixture.invalid/video') {
          return new Response(renderedVideo!.stdout);
        }
        return new Response(null, { status: 403 });
      };
      const settings = createEngineSettings({
        keys, codes, userData, now,
        checkHiggsfield: createHiggsfieldKeyCheck(keys, videoTransport),
        request: async (url, init) => {
          lookedUpKey = url === policy.byok.meshy_balance_url
            && new Headers(init?.headers).get('Authorization') === `Bearer ${meshyKey}`;
          return edges ? Response.json({ message: meshyKey }, { status: 401 }) : Response.json({ balance: 1 });
        },
      });
      const observations: string[] = [];
      function check(name: string, pass: boolean) {
        const event = { name, pass };
        logs.push(event);
        ctx.recorder.event('desktop.check', event);
        if (!pass) observations.push(name);
      }
      const engine = async (capability: 'gen3d' | 'video') => (await settings.snapshot()).engines.find(row => row.capability === capability);
      const compareDisplay = async (capability: 'gen3d' | 'video') => {
        const actual = await engine(capability);
        const expected = await resolve(capability, { policy: pickPolicy, keys, seatsFile: codes.seatsPath, now });
        check(`${capability} settings match resolver`, 'none' in expected
          ? actual?.source === 'missing' && actual.guidance === expected.guidance
          : actual?.provider === expected.provider && actual.source === expected.source);
      };
      const photo = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
      const model = fixtureGlb();
      let meshyCalls = 0;
      let rejectMesh = false;
      let received = false;
      const transport = Object.assign(async (url: string | URL | Request, init?: RequestInit) => {
        const req = new Request(url, init);
        const auth = req.headers.get('authorization');
        const origin = new URL(req.url).origin;
        if (origin === pack.meshy.asset_origin && !auth) return new Response(new Uint8Array(model));
        if (origin !== new URL(policy.byok.meshy_balance_url).origin || auth !== `Bearer ${meshyKey}`) {
          return new Response(null, { status: 403 });
        }
        if (req.method === 'POST') {
          meshyCalls++;
          if (rejectMesh) return Response.json({ message: meshyKey }, { status: 401 });
          if ((await req.json()).image_url !== 'data:image/png;base64,' + photo.toString('base64')) throw Error('wrong image');
          return Response.json({ result: 'fixture-task' }, { status: 202 });
        }
        return Response.json({ status: 'SUCCEEDED', model_urls: { glb: pack.meshy.asset_origin + '/fixture.glb' } });
      }, { preconnect() {} });
      const generate3d = () => handleGen3dStart('photo-meshy', photo, {
        ...settings.gen3d(), policy: gpuPolicy, fetch: transport, now: () => new Date(now()),
        outPath: stage => join(project, stage + '.glb'),
      }, new AbortController().signal, (_, update) => {
        if (update.type === 'quality-ready') received = model.equals(update.bytes);
      });
      try {
        if (edges) {
          available = false;
          check('encryption refusal', await settings.act('save', 'meshy', meshyKey) === 'vaultUnavailable');
          check('no plaintext or partial file', readdirSync(userData).length === 0);
          available = true;
          await adoptSeat({
            relay: 'https://relay.example.invalid', grant: 'fixture-grant', seat: 'fixture-seat', token: 'fixture-seat-token',
            from: 'Class fixture', jobs, until, redeemedAt: new Date(now()).toISOString(),
          }, codes.seatsPath);
          await settings.refreshSeats();
          check('active seat', (await engine('gen3d'))?.source === 'seat');
          await compareDisplay('gen3d');
        }
        mkdirSync(project);
        check('Meshy stored', await enterKey(settings, 'meshy', meshyKey));
        check('own key selected', (await engine('gen3d'))?.source === 'own-key');
        await compareDisplay('gen3d');
        const message = await settings.act('check', 'meshy', null);
        check('Meshy response classified', message === (edges ? 'invalidKey' : 'verified'));
        check('balance check sent stored key', lookedUpKey);

        if (edges) {
          expired = true;
          await settings.refreshSeats();
          check('relay expiry observed', (await settings.snapshot()).codes[0]?.state === 'ended');
          check('own key remains selected after expiry', (await engine('gen3d'))?.source === 'own-key');
        }
        const generated = await generate3d();
        check('photo request used Meshy own key once', generated.status === 'finished' && received && meshyCalls === 1);
        rejectMesh = true;
        const meshFailure = await generate3d();
        check('echoed provider error classified', meshFailure.status === 'fallback' && meshFailure.reason === 'provider');
        logs.push(meshFailure, { message, state: await settings.snapshot() });

        if (edges) {
          check('tabs switch between engines and credits sections', await switchTabsVisibility());
          check('seat badges stay keyed across add/remove during refresh',
            await seatBadgesAcrossRefreshMutation(userData, keys, jobs, until, now));
          check('save queued behind refresh', await saveWhileBusy());
          const saveEdgeResults = await saveEdges(userData);
          check('vault write failure reaches renderer and preserves prior key', saveEdgeResults.failed);
          check('overlapping saves serialize and reach vault', saveEdgeResults.concurrent);
          const calls = meshyCalls;
          await settings.act('fallback', 'own_key', false);
          check('expired code cannot spend when disabled', (await generate3d()).status === 'fallback' && meshyCalls === calls);
          await settings.act('fallback', 'own_key', true);
          check('key removed', await settings.act('remove', 'meshy', null) === 'removed');
          check('removed key cannot spend', (await generate3d()).status === 'fallback' && meshyCalls === calls);
          check('missing key shown after removal', (await engine('gen3d'))?.source === 'missing');
          await compareDisplay('gen3d');
          check('fallback change saved', await settings.act('fallback', 'wall_photo', false) === 'saved');
          let attached = false;
          await handleGen3dGenerate(null, {
            start: generate3d, flushProgress: async () => {}, hasModel: () => false,
            fallbackAsset: async () => { attached = true; return undefined; }, studio: () => initialStudioState(),
          });
          check('wall fallback disabled skips photo import', !attached);
          const reopened = createEngineSettings({ keys, userData });
          check('fallback restored after reopening', (await reopened.snapshot()).fallback.wall_photo === false);
          check('offline rule remains fixed', await settings.act('fallback', 'offline', false) === 'failed'
            && (await reopened.snapshot()).fallback.offline);
        } else {
          check('Higgsfield stored', await enterKey(settings, 'higgsfield', videoKey));
          check('Higgsfield check accepted', await settings.act('check', 'higgsfield', null) === 'verified');
          rejectVideoKey = true;
          check('Higgsfield check rejected', await settings.act('check', 'higgsfield', null) === 'invalidKey');
          await compareDisplay('video');
          rejectVideoKey = false;
          const auth = await settings.tourAuth(videoTransport);
          const tour = selectTourEngine(auth, codes.seatsPath)?.(project, event => logs.push(event));
          const input = { image: new Blob([new Uint8Array(photo)], { type: 'image/png' }),
            prompt: 'fixture', seconds: higgsfieldPack.video.defaultSeconds };
          const video = await tour?.imageToVideo(input);
          check('video request used Higgsfield own key once', tour?.kind === 'apiKey' && !!video?.ok && videoCalls === 1);
          await settings.act('remove', 'higgsfield', null);
          check('open tour forgets removed key', !(await tour?.imageToVideo(input))?.ok && videoCalls === 1);
        }
        logs.push(await settings.snapshot());
        writeFileSync(logPath, JSON.stringify(logs));
        check('zero raw keys in vault, logs, settings and project bytes',
          cleanFiles(userData, [meshyKey, videoKey]));
        return observations.length ? { ok: false, diff: observations.join('\n') } : { ok: true };
      } finally {
        rmSync(userData, { recursive: true, force: true });
      }
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [scene(false), scene(true)];
