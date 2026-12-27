import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { conceptPolicy, createConcepts, type Brief } from '../../../../apps/desktop/src/booth-studio/concept-3up.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');

const UNDO_EDITS_SCRIPT = `
import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import { JSDOM } from 'jsdom';
const dom = new JSDOM('<!doctype html><body></body>');
globalThis.document = dom.window.document;
globalThis.window = dom.window;
globalThis.createImageBitmap = async () => ({ close() {} });
dom.window.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: () => () => ({ width: 1 }) });
dom.window.HTMLCanvasElement.prototype.toBlob = callback => callback(new Blob(['sample'], { type: 'image/png' }));

class FakeGroup {
  children = [];
  userData = {};
  add(child) { this.children.push(child); }
  remove(child) { this.children = this.children.filter(c => c !== child); }
}
class FakeMesh {
  position = { y: 0 };
  castShadow = false;
  receiveShadow = false;
}
mock.module('three', () => ({
  Vector3: class {},
  Group: FakeGroup,
  Mesh: FakeMesh,
  BoxGeometry: class {},
  MeshStandardMaterial: class {},
  Object3D: class {},
  Texture: class { dispose() {} },
}));

mock.module('./apps/desktop/src/booth-studio/prop-shelf-model.ts', () => ({ buildShelfItem: () => new FakeGroup() }));
mock.module('./apps/desktop/src/booth-studio/concept-picture.ts', () => ({ conceptArtwork: async () => document.createElement('canvas'), conceptPicture: async () => undefined }));

const { boothStudioPolicy, initialStudioState, studioReducer } = await import('./apps/desktop/src/booth-studio/booth-model.js');
const { conceptEditor } = await import('./apps/desktop/src/booth-studio/concept-3up-panel.js');
const { conceptPolicy, createConcepts } = await import('./apps/desktop/src/booth-studio/concept-3up.js');
const { initialPropState, propReducer } = await import('./apps/desktop/src/booth-studio/gen3d-props.js');

const asset = (id) => ({ id, name: id + '.png', widthPx: 1, heightPx: 1 });
const byKind = (kind) => boothStudioPolicy().panels.find(panel => panel.kind === kind).id;
const policy = boothStudioPolicy();
let studio = studioReducer(initialStudioState(), { type: 'add-asset', asset: asset('original') });
studio = studioReducer(studio, { type: 'assign', panelId: byKind('back'), assetId: 'original' });
const props = propReducer(initialPropState(), { type: 'add', id: 'original-prop', name: 'original.glb', bounds: conceptPolicy.prop.bounds, faces: 12 }, studio.dims).state;
let current = { studio, props };
const bitmaps = new Map();
const propGroup = new FakeGroup();
const propObjects = new Map();
const originalNodes = { pivot: new FakeGroup(), centering: new FakeGroup() };
propGroup.add(originalNodes.pivot);
propObjects.set('original-prop', originalNodes);
const disposed = [];
const editor = conceptEditor({
  read: () => current,
  write: (next) => { current = next; },
  decode: async () => ({ url: 'blob:test', texture: { dispose() {} }, widthPx: 1, heightPx: 1 }),
  bitmaps,
  propGroup,
  propObjects,
  disposeProp: (node) => disposed.push(node),
  translate: (key) => key,
});
const png = new Blob([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aUioAAAAASUVORK5CYII='), c => c.charCodeAt(0))], { type: 'image/png' });
const generated = await createConcepts(
  { event: 'Expo', area: '3 x 3 m', tone: 'bright', requirements: 'display' },
  { async planConcepts() { return conceptPolicy.axes; }, async generateImage() { return png; } },
);
await editor.apply(generated.cards[1]);
const editedId = current.props.props[0].id;

// Subsequent edits: add picture, resize booth, add 3D prop.
current = {
  ...current,
  studio: studioReducer(
    studioReducer(
      studioReducer(current.studio, { type: 'add-asset', asset: asset('added-pic') }, policy),
      { type: 'assign', panelId: byKind('back'), assetId: 'added-pic' },
      policy,
    ),
    { type: 'set-dims', input: { widthM: 5, depthM: 4, heightM: 3 } },
    policy,
  ),
  props: propReducer(current.props, { type: 'add', id: 'user-prop', name: 'desk.glb', bounds: conceptPolicy.prop.bounds, faces: 24 }, { widthM: 5, depthM: 4, heightM: 3 }).state,
};
current.props = propReducer(current.props, { type: 'move', id: editedId, position: { x: 1, z: 1 } }, current.studio.dims).state;
const editedPosition = current.props.props.find(prop => prop.id === editedId).position;
const userNodes = { pivot: new FakeGroup(), centering: new FakeGroup() };
propGroup.add(userNodes.pivot);
propObjects.set('user-prop', userNodes);

editor.restore();
assert.deepEqual(current.studio.dims, { widthM: 5, depthM: 4, heightM: 3 });
assert.equal(current.studio.panels[byKind('back')]?.assetId, 'added-pic');
assert.equal(current.studio.assets.some(item => item.id === 'added-pic'), true);
assert.deepEqual(current.props.props.map(prop => prop.id), ['original-prop', editedId, 'user-prop']);
assert.deepEqual(current.props.props.find(prop => prop.id === editedId).position, editedPosition);
assert.equal(propObjects.has(editedId), true);
assert.equal(propObjects.has('user-prop'), true);
assert.equal(disposed.includes(userNodes.centering), false);
assert.equal(propObjects.has('original-prop'), true);
console.log('UNDO_EDITS_OK');
`;

const PANEL_EDGES_SCRIPT = `
import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import { JSDOM } from 'jsdom';

mock.module('three', () => ({
  Vector3: class {},
  Group: class {},
  Mesh: class {},
  BoxGeometry: class {},
  MeshStandardMaterial: class {},
  Object3D: class {},
  Texture: class {},
}));

mock.module('./apps/desktop/src/booth-studio/prop-shelf-model.ts', () => ({ buildShelfItem: () => ({}) }));
mock.module('./apps/desktop/src/booth-studio/concept-picture.ts', () => ({ conceptArtwork: async () => document.createElement('canvas'), conceptPicture: async () => undefined }));

const { boothStrings } = await import('./apps/desktop/src/booth-studio/booth-strings.js');
const { mountConceptPanel } = await import('./apps/desktop/src/booth-studio/concept-3up-panel.js');
const { conceptPolicy } = await import('./apps/desktop/src/booth-studio/concept-3up.js');

const seed = Number(process.env.SEED || '0');
const png = new Blob([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aUioAAAAASUVORK5CYII='), c => c.charCodeAt(0))], { type: 'image/png' });
const dom = new JSDOM('<!doctype html><html><body></body></html>');
globalThis.document = dom.window.document;
globalThis.window = dom.window;
globalThis.createImageBitmap = async (blob) => {
  if (!blob.size) throw new Error('empty image');
  return { close() {} };
};
const translate = (key) => boothStrings.locales.en[key] ?? key;
const settle = () => new Promise(resolve => setTimeout(resolve, 25));
const mount = (seams) => {
  const dialog = dom.window.document.createElement('dialog');
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
  const open = dom.window.document.createElement('button');
  const undo = dom.window.document.createElement('button');
  mountConceptPanel({ dialog, open, undo, translate, seams, apply: async () => undefined, restore: () => undefined });
  return { dialog, open };
};

const offlinePanel = mount({});
offlinePanel.open.click();
await settle();
assert.equal(offlinePanel.dialog.querySelectorAll('.concept-cards article').length, 3);
const offlineNotice = offlinePanel.dialog.querySelector('footer[role="status"]')?.textContent ?? '';
assert.equal(offlineNotice.includes(translate('concept-words.samples')), true);
assert.equal(offlineNotice.includes(translate('concept-words.backgrounds')), true);

const successful = conceptPolicy.axes[seed % conceptPolicy.axes.length];
const partialPanel = mount({
  async planConcepts() { return conceptPolicy.axes; },
  async generateImage(prompt) {
    if (Object.values(successful.prompts).some(value => prompt.startsWith(value))) return png;
    throw new Error('image unavailable');
  },
});
partialPanel.open.click();
await settle();
assert.equal(partialPanel.dialog.querySelectorAll('.concept-cards article').length, 1);
const partialNotice = partialPanel.dialog.querySelector('footer[role="status"]')?.textContent ?? '';
assert.equal(partialNotice.includes(translate('concept.engine')), true);
assert.equal(partialNotice.includes(translate('concept.partial')), true);
console.log('PANEL_EDGES_OK');
`;

const png = new Blob([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aUioAAAAASUVORK5CYII='), character => character.charCodeAt(0))], { type: 'image/png' });
const distinct = (values: unknown[]) => new Set(values.map(value => JSON.stringify(value))).size;

type Check = (name: string, actual: unknown, expected: unknown) => void;

async function checkParts(id: string, check: Check) {
  const mode = id.endsWith('-EDGES') ? 'edge' : 'main';
  let data: any = {};
  try {
    data = JSON.parse(execFileSync(process.execPath, ['src/ux-sim/sim-world/desktop/pavilion-concept-parts.ts', mode], { cwd: REPO, encoding: 'utf8', timeout: 30_000 }));
  } catch (error) {
    data = { error: String(error).replace(/\s+/g, ' ') };
  }
  const brief = { event: 'Independent expo', area: '3 × 3 m', tone: 'bright', requirements: 'product display' };
  const names = ['concept.wood.name', 'concept.gallery.name', 'concept.blocks.name'];
  const colors = [['#C78A5C', '#FFF4E4', '#627756'], ['#F4F5F7', '#D0D6DF', '#283244'], ['#F76707', '#245CCC', '#FFC833']];
  const props = [
    [{ x: -0.5, z: -0.75 }, { x: 0.23 * 3, z: 0.18 * 3 }, { x: 0, z: 0 }],
    [{ x: -0.24 * 3, z: -0.16 * 3 }, { x: 0.22 * 3, z: -0.16 * 3 }, { x: 0, z: 0.19 * 3 }],
    [{ x: -0.26 * 3, z: -0.17 * 3 }, { x: 0.4999999999999999, z: 0.2500000000000001 }, { x: -0.8749999999999999, z: 0.375 }, { x: 0.24 * 3, z: -0.23 * 3 }],
  ];
  const colorTitles = [
    ['concept-words.color.oak #C78A5C', 'concept-words.color.cream #FFF4E4', 'concept-words.color.olive #627756'],
    ['concept-words.color.offWhite #F4F5F7', 'concept-words.color.lightGrey #D0D6DF', 'concept-words.color.navy #283244'],
    ['concept-words.color.orange #F76707', 'concept-words.color.blue #245CCC', 'concept-words.color.yellow #FFC833'],
  ];
  const concept = (x: any) => ({ received: x?.received, names: x?.names, colors: x?.colors, pictures: x?.pictures,
    prompts: x?.prompts?.length, promptBrief: x?.prompts?.every((p: string) => Object.values(brief).every(v => p.includes(v))),
    grid: /\.concept-cards\s*\{\s*display:\s*grid;\s*grid-template-columns:\s*repeat\(3,/.test(x?.css ?? ''),
    applied: x?.applied });
  const expected = (i: number) => ({ received: [brief], names, colors: colorTitles, pictures: [1, 1, 1], prompts: 6, promptBrief: true, grid: true,
    applied: { palette: colors[i], positions: props[i], pictures: [true, true], open: false, undo: true } });
  const table: Array<{ part: string; event: () => unknown; expect: unknown }> = mode === 'main' ? [
    { part: 'C1.1 Three concepts from one brief', event: () => [data.a?.received, data.a?.names, data.a?.prompts?.length, data.a?.prompts?.every((p: string) => Object.values(brief).every(v => p.includes(v)))], expect: [[brief], names, 6, true] },
    { part: 'C1.2 Every concept includes panel pictures', event: () => [data.a?.pictures, ...[data.a, data.b, data.c].map(x => x?.applied?.pictures)], expect: [[1, 1, 1], [true, true], [true, true], [true, true]] },
    { part: 'C1.3 Every concept includes colors', event: () => [data.a?.colors, ...[data.a, data.b, data.c].map(x => x?.applied?.palette)], expect: [colorTitles, ...colors] },
    { part: 'C1.4 Every concept includes prop placement', event: () => [data.a, data.b, data.c].map(x => x?.applied?.positions), expect: props },
    { part: 'C1.5 Concepts displayed side by side', event: () => [data.a?.names, /\.concept-cards\s*\{\s*display:\s*grid;\s*grid-template-columns:\s*repeat\(3,/.test(data.a?.css ?? '')], expect: [names, true] },
    { part: 'C1.6 Select one and continue editing', event: () => data.b?.applied, expect: expected(1).applied },
    { part: 'U1.1 Create three concepts with fake engines', event: () => concept(data.u), expect: expected(1) },
  ] : [
    { part: 'E1.1 Guidance when an engine is unavailable', event: () => [data.llm?.notice, data.image?.notice], expect: ['concept-words.samples', 'concept-words.backgrounds'] },
    { part: 'E1.2 Display only the successful concept', event: () => data.partial?.names, expect: [names[1]] },
    { part: 'E1.3 Fixed default sample for a blank brief', event: () => data.blank?.received, expect: [{ event: 'concept.sample.event', area: 'concept.sample.area', tone: 'concept.sample.tone', requirements: 'concept.sample.requirements' }] },
  ];
  for (const row of table) {
    try { check(row.part, row.event(), row.expect); }
    catch (error) { check(row.part, String(error), row.expect); }
  }
}
const scenes: Array<{ id: string; title: string; check: (check: Check, seed: number, root: string) => Promise<void> }> = [
  { id: 'PAVILION-CONCEPT-3UP', title: 'Compare one brief and apply and undo the second concept', async check(check, seed) {
    const brief = { event: `Spring expo ${seed}`, area: '3 × 3 m', tone: 'bright', requirements: 'product display' };
    const received: Brief[] = [];
    const prompts: string[] = [];
    const result = await createConcepts(brief, {
      async planConcepts(input) { received.push(input); return conceptPolicy.axes; },
      async generateImage(prompt) { prompts.push(prompt); return png; },
    });
    check('single brief', received, [brief]);
    check('cards with distinct names, palettes and layouts', [
      distinct(result.cards.map(card => card.plan.name)),
      distinct(result.cards.map(card => card.plan.colors)),
      distinct(result.cards.map(card => card.plan.props)),
    ], [3, 3, 3]);
    check('each image prompt includes the brief', prompts.length === 6 && prompts.every(prompt => Object.values(brief).every(value => prompt.includes(value))), true);
    const card = result.cards[1];
    if (!card) return;
    check('both images returned', [card.art.back.kind, card.art.fascia.kind], ['generated', 'generated']);
    const out = execFileSync(process.execPath, ['src/ux-sim/sim-world/desktop/pavilion-concept-click.ts'], { cwd: REPO, encoding: 'utf8', timeout: 15_000 });
    check('panel click applies and undoes through conceptEditor', out.includes('CONCEPT_CLICK_OK'), true);
  } },
  { id: 'PAVILION-CONCEPT-3UP-UNDO-EDITS', title: 'Undo concept preserves subsequent picture, resize and 3D prop edits', async check(check) {
    const out = execFileSync(process.execPath, ['-e', UNDO_EDITS_SCRIPT], { cwd: REPO, encoding: 'utf8', timeout: 15_000 });
    check('conceptEditor.restore preserves picture, resize and 3D prop edits', out.includes('UNDO_EDITS_OK'), true);
  } },
  { id: 'PAVILION-CONCEPT-3UP-EDGES', title: 'Offline samples, failed images and blank inputs', async check(check, seed, root) {
    const before = readdirSync(root);
    const offline = await createConcepts({ event: ' ', requirements: '' });
    check('sample notices', offline.notices, ['concept.samplePlans', 'concept.sampleImages']);
    check('three samples', offline.cards.map(card => [card.art.back.kind, card.art.fascia.kind]), [
      ['sample', 'sample'], ['sample', 'sample'], ['sample', 'sample'],
    ]);
    check('blank brief uses examples', offline.brief, {
      event: 'Spring Living Expo', area: '3 × 3 m corner booth', tone: 'Bright and welcoming', requirements: 'Product display and consultation table',
    });
    const successful = conceptPolicy.axes[seed % conceptPolicy.axes.length]!;
    const partial = await createConcepts(offline.brief, {
      async planConcepts() { return conceptPolicy.axes; },
      async generateImage(prompt) {
        if (Object.values(successful.prompts).some(value => prompt.startsWith(value))) return png;
        if (prompt.startsWith(conceptPolicy.axes[0]!.prompts.back)) return new Blob([], { type: png.type });
        throw new Error('image unavailable');
      },
    });
    check('only complete card displayed', partial.cards.map(card => card.plan.axis), [successful.axis]);
    check('partial notice', partial.notices, ['concept.partial']);
    const failed = await createConcepts({}, { async planConcepts() { throw new Error('planner unavailable'); } });
    check('failed planner yields no cards', failed.cards, []);
    check('failed planner notice', failed.notices.includes('concept.planFailed'), true);
    const failedImages = await createConcepts({}, { async generateImage() { throw new Error('image engine unavailable'); } });
    check('failed images yield no cards', failedImages.cards, []);
    check('failed images notice', failedImages.notices.includes('concept.none'), true);

    const panelOut = execFileSync(process.execPath, ['-e', PANEL_EDGES_SCRIPT], {
      cwd: REPO,
      env: { ...process.env, SEED: String(seed) },
      encoding: 'utf8',
      timeout: 15_000,
    });
    check('DOM concept panel shows offline notices and partial-failure cards/notices', panelOut.includes('PANEL_EDGES_OK'), true);
    check('no result files written', readdirSync(root), before);
  } },
];

export const simWorldScenarios: readonly SimWorldScenario[] = scenes.map(scene => ({
  id: scene.id,
  title: scene.title,
  async run(ctx) {
    const failures: string[] = [];
    const check: Check = (name, actual, expected) => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        failures.push(`${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
      }
    };
    if (scene.id !== 'PAVILION-CONCEPT-3UP-UNDO-EDITS') {
      await checkParts(scene.id, check);
    }
    try {
      await scene.check(check, ctx.seed, ctx.universeRoot);
    } catch (error) {
      failures.push(`existing scene check: expected completion, observed ${String(error).replace(/\s+/g, ' ')}`);
    }
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}));
