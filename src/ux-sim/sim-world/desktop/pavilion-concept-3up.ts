import { readdirSync } from 'node:fs';
import { boothStudioPolicy, initialStudioState, studioReducer } from '../../../../apps/desktop/src/booth-studio/booth-model.js';
import { applyConcept, conceptPolicy, createConcepts, undoConcept, type Brief } from '../../../../apps/desktop/src/booth-studio/concept-3up.js';
import { initialPropState, propReducer } from '../../../../apps/desktop/src/booth-studio/gen3d-props.js';
import type { SimWorldScenario } from '../types.js';

const png = new Blob([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aUioAAAAASUVORK5CYII='), character => character.charCodeAt(0))], { type: 'image/png' });
const asset = (id: string) => ({ id, name: `${id}.png`, widthPx: 1, heightPx: 1 });
const byKind = (kind: 'back' | 'fascia') => boothStudioPolicy().panels.find(panel => panel.kind === kind)!.id;
const distinct = (values: unknown[]) => new Set(values.map(value => JSON.stringify(value))).size;

type Check = (name: string, actual: unknown, expected: unknown) => void;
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
    let studio = studioReducer(initialStudioState(), { type: 'add-asset', asset: asset('original') });
    studio = studioReducer(studio, { type: 'assign', panelId: byKind('back'), assetId: 'original' });
    const props = propReducer(initialPropState(), { type: 'add', id: 'original-prop', name: 'original.glb', bounds: conceptPolicy.prop.bounds, faces: 12 }, studio.dims).state;
    const booth = { studio, props };
    const change = applyConcept(booth, card, { back: asset('second-back'), fascia: asset('second-fascia') }, 'second');
    check('chosen pictures applied', [change.current.studio.panels[byKind('back')]?.assetId, change.current.studio.panels[byKind('fascia')]?.assetId], ['second-back', 'second-fascia']);
    check('chosen color', change.current.palette, ['#F4F5F7', '#D0D6DF', '#283244']);
    check('chosen props', change.current.props.props.map(prop => [prop.id, prop.position]), [
      ['second-0', { x: -0.72, z: -0.48 }],
      ['second-1', { x: 0.66, z: -0.48 }],
      ['second-2', { x: 0, z: 0.5700000000000001 }],
    ]);
    check('previous booth restored', undoConcept(change) === booth, true);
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
    check('no result files written', readdirSync(root), before);
  } },
];

export const simWorldScenarios: readonly SimWorldScenario[] = scenes.map(scene => ({
  id: scene.id,
  title: scene.title,
  async run(ctx) {
    const failures: string[] = [];
    await scene.check((name, actual, expected) => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
      }
    }, ctx.seed, ctx.universeRoot);
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}));
