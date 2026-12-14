import { generateDictionary } from '../../../../scripts/booth/photocraft-dictionary.js';
import { handlePhotoPlanEvent, loadDictionary, validatePlan } from '../../../../apps/desktop/src/booth-studio/photocraft-dictionary.js';
import type { SimWorldScenario } from '../types.js';

const brightness = 'image.adjustments.brightnessContrast';
const canvas = 'image.canvasSize';
type Check = (name: string, actual: unknown, expected: unknown) => void;

function failureMessage(run: () => unknown) {
  try {
    run();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

const scenes: Array<{ id: string; title: string; check: (check: Check) => void }> = [
  {
    id: 'BOOTH-PHOTOCRAFT-DICT',
    title: 'Registry selection and plan defaults',
    check(check) {
      const dict = loadDictionary();
      const dump = [
        { id: 'image.crop', label: 'Crop', params: '{}', needsDocument: true },
        { id: 'image.autoColor', label: 'Auto Color', params: '{}', needsDocument: true },
        { id: 'image.autoTone', label: 'Auto Tone', params: '{}', needsDocument: true },
      ];
      const selection = JSON.parse(generateDictionary(dump, ['image.crop', 'image.autoColor'], dict.source));
      check('unchanged selected registry rows', selection.commands, [
        { id: 'image.autoColor', label: 'Auto Color', params: '{}', needsDocument: true },
        { id: 'image.crop', label: 'Crop', params: '{}', needsDocument: true },
      ]);
      check('committed dictionary provenance and size', [dict.source.version, dict.source.commit, dict.commands.length], ['0.24.6', '3d66f4ef4', 28]);
      const plan = validatePlan([
        { id: brightness, params: { brightness: 30 } },
        { id: canvas, params: { width: 1080, height: 1080, anchor: 'center', extensionColor: 'white' } },
      ], dict);
      check('normalized plan', [plan.ok, plan.steps], [true, [
        { id: brightness, params: { brightness: 30, contrast: 0, legacy: false } },
        { id: canvas, params: { width: 1080, height: 1080, units: 'px', relative: false, anchor: 'center', extensionColor: 'white' } },
      ]]);
    },
  },
  {
    id: 'BOOTH-PHOTOCRAFT-DICT-REFUSE',
    title: 'Clamp inputs and explain refusals',
    check(check) {
      const dict = loadDictionary();
      const high = [{ id: brightness, params: { brightness: 400 } }];
      const clamped = validatePlan(high, dict);
      check('clamp and note', [clamped.ok, clamped.steps[0]?.params.brightness, clamped.notes], [
        true, 150, ['image.adjustments.brightnessContrast: brightness 400 clamped to 150 (-150..150)'],
      ]);
      check('refuse out of range', validatePlan(high, dict, { outOfRange: 'refuse' }).refusals, [
        { index: 0, id: brightness, reason: 'brightness 400 outside -150..150' },
      ]);
      const invalid = validatePlan([
        { id: 'image.explode' }, { id: canvas, params: { anchor: 'middle' } }, { id: brightness, params: [] },
      ], dict);
      check('plan refusals', [invalid.ok, invalid.refusals], [false, [
        { index: 0, id: 'image.explode', reason: 'unknown command image.explode' },
        { index: 1, id: canvas, reason: 'anchor must be one of: topLeft, top, topRight, left, center, right, bottomLeft, bottom, bottomRight' },
        { index: 2, id: brightness, reason: 'params must be an object' },
      ]]);
      check('empty plan', validatePlan([], dict).reason, 'expected a non-empty plan array');
      check('missing registry command', failureMessage(() => generateDictionary([], ['image.notThere'], dict.source)), 'PhotoCraft dump missing included command image.notThere');
      check('missing provenance', failureMessage(() => loadDictionary({ commands: [] })), 'Missing PhotoCraft dictionary source');
    },
  },
  {
    id: 'BOOTH-PHOTOCRAFT-DICT-EVENT',
    title: 'Submit a synthetic photo plan through its event handler',
    check(check) {
      const type = 'booth.photo-plan.submitted';
      check('accepted event', handlePhotoPlanEvent({ type, planJson: '[{"id":"image.adjustments.brightnessContrast","params":{"brightness":30}}]' }), {
        ok: true, steps: [{ id: brightness, params: { brightness: 30, contrast: 0, legacy: false } }],
        refusals: [], notes: [], reason: null, status: 'Photo plan ready',
      });
      check('malformed event plan', handlePhotoPlanEvent({ type, planJson: '[' }), {
        ok: false, steps: [], refusals: [{ index: -1, id: '', reason: 'invalid plan JSON' }],
        notes: [], reason: 'invalid plan JSON', status: 'Photo plan refused: invalid plan JSON',
      });
    },
  },
];

export const simWorldScenarios: readonly SimWorldScenario[] = scenes.map(scene => ({
  id: scene.id,
  title: scene.title,
  async run(ctx) {
    const failures: string[] = [];
    scene.check((name, actual, expected) => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
      }
    });
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}));
