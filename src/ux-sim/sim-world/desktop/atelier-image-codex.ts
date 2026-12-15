import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { boothStudioPolicy, checkImageFile, initialStudioState, studioReducer } from '../../../../apps/desktop/src/booth-studio/booth-model.js';
import { createPanelImageRequest } from '../../../kit/atelier-image/codex.js';
import { generatePanelImage, type ImageEngine } from '../../../kit/atelier-image/contract.js';
import type { SimWorldScenario } from '../types.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGPQLNj/HwAEdgJYBOGPbwAAAABJRU5ErkJggg==', 'base64');
const sentinel = 'fixture-private-value';
const fixtureImage = { bytes: png, mime: 'image/png' };
const fallback: ImageEngine = {
  async generateImage() { return { status: 'ready', image: fixtureImage }; },
  async editImage() { return { status: 'ready', image: fixtureImage }; },
};

type Case = 'ready' | 'missing' | 'signed-out' | 'no-source' | 'failed';

async function exercise(mode: Case, universe: string) {
  const root = await mkdtemp(join(universe, 'panel-image-'));
  const cli = join(root, 'codex');
  const images = join(root, 'images');
  const fixture = join(root, 'fixture.png');
  const env = {
    ELANOUS_BOOTH_CODEX_BIN: cli,
    ELANOUS_BOOTH_CODEX_IMAGE_DIR: images,
    OPENAI_API_KEY: sentinel,
    CODEX_API_KEY: sentinel,
    OPENAI_BASE_URL: sentinel,
  };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  try {
    await mkdir(images);
    await writeFile(fixture, png);
    if (mode !== 'missing' && mode !== 'no-source') {
      await writeFile(cli, `#!/bin/sh
set -eu
[ -z "${'${OPENAI_API_KEY:-}${CODEX_API_KEY:-}${OPENAI_BASE_URL:-}'}" ] || exit 1
printf '%s%s\n' 'fixture-' 'private-value' >&2
case "$*" in
  *'login status'*) ${mode === 'signed-out' ? 'exit 1' : "printf 'Logged in using ChatGPT\\n'"}; exit ;;
esac
${mode === 'failed' ? 'exit 1' : ''}
case "$*" in *'back wall'*) ;; *) exit 1 ;; esac
mkdir "$ELANOUS_BOOTH_CODEX_IMAGE_DIR/abcd"
cp "$ELANOUS_BOOTH_CODEX_IMAGE_DIR/../fixture.png" "$ELANOUS_BOOTH_CODEX_IMAGE_DIR/abcd/panel.png"
printf '%s\n' '{"type":"thread.started","thread_id":"abcd"}'
`, { mode: 0o700 });
    }
    Object.assign(process.env, env);

    const generate = createPanelImageRequest({
      higgsfield: mode === 'signed-out' || mode === 'missing' ? fallback : undefined,
    });
    const policy = boothStudioPolicy();
    const panelId = policy.panels.find(panel => panel.kind === 'back')!.id;
    let state = studioReducer(initialStudioState(policy), { type: 'select-panel', panelId });
    state = studioReducer(state, { type: 'add-asset', asset: { id: 'original', name: 'original.png', widthPx: 1, heightPx: 1 } });
    state = studioReducer(state, { type: 'assign', panelId, assetId: 'original' });
    const result = await generatePanelImage(() => generate('Graphic for the back wall'), async image => {
      const file = new File([new Uint8Array(image.bytes)], 'generated.png', { type: image.mime });
      if (!checkImageFile(file, policy).ok || !png.equals(Buffer.from(await file.arrayBuffer()))) return false;
      state = studioReducer(state, { type: 'add-asset', asset: { id: 'generated', name: file.name, widthPx: 1, heightPx: 1 } });
      state = studioReducer(state, { type: 'assign', panelId, assetId: 'generated' });
      return true;
    });
    const files = (await readdir(images, { recursive: true })).filter(entry => entry.endsWith('.png'));
    const paths = await readdir(root, { recursive: true, withFileTypes: true });
    const contents = await Promise.all(paths.filter(entry => entry.isFile()).map(entry => readFile(join(entry.parentPath, entry.name))));
    const noToken = !JSON.stringify(result).includes(sentinel) && contents.every(file => !file.includes(sentinel));
    return { ...result, attached: state.panels[panelId]?.assetId, assets: state.assets.length, files: files.length, noToken };
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  }
}

const connected = { key: 'status.panelImageReady', attached: 'generated', assets: 2, files: 0, noToken: true };
const untouched = { attached: 'original', assets: 1, files: 0, noToken: true };
const expected = {
  ready: { ...connected, engine: 'codex', files: 1 },
  missing: { ...connected, engine: 'higgsfield' },
  'signed-out': { ...connected, engine: 'higgsfield' },
  'no-source': { ...untouched, key: 'status.panelImageConnect' },
  failed: { ...untouched, key: 'error.panelImageFailed' },
};

function scene(id: string, title: string, cases: readonly Case[]): SimWorldScenario {
  return {
    id, title,
    async run(ctx) {
      const diffs: string[] = [];
      for (const mode of cases) {
        const actual = await exercise(mode, ctx.universeRoot);
        const want = expected[mode];
        ctx.recorder.event('desktop.check', { mode, actual, expected: want });
        const keys = new Set([...Object.keys(want), ...Object.keys(actual)]);
        for (const key of keys as Set<keyof typeof actual>) {
          const value = (want as Partial<typeof actual>)[key];
          if (actual[key] !== value) diffs.push(`${mode} ${key}: expected ${value}, got ${actual[key]}`);
        }
      }
      return diffs.length ? { ok: false, diff: diffs.join('\n') } : { ok: true };
    },
  };
}

export const simWorldScenarios = [
  scene('ATELIER-IMAGE-CODEX', 'Generate one panel graphic using the Codex session', ['ready']),
  scene('ATELIER-IMAGE-CODEX-EDGES', 'Unavailable sources and generation failure', ['missing', 'signed-out', 'no-source', 'failed']),
];
