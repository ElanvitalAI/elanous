import { approveGen3dText, handleGen3dEvent } from '../../../../apps/desktop/src/booth-studio/gen3d-main.js';
import { createGen3dTextSession, handleGen3dTextEvent, textPolicy, type CodexRunner } from '../../../../apps/desktop/src/booth-studio/gen3d-text.js';
import type { SimWorldScenario } from '../types.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
type Check = (name: string, actual: unknown, expected: unknown) => void;

function fixture(seed: number) {
  const session = createGen3dTextSession();
  const id = `stool-${seed}`;
  const requests: string[] = [];
  const stages: Array<[string, string]> = [];
  const inputs: string[] = [];
  const start = (propId: string, bytes: Uint8Array) => {
    requests.push(propId);
    return handleGen3dEvent({ type: 'booth.gen3d.requested', bytes }, {
      endpoint: 'sim-endpoint',
      convert: async (_model, _budget, photo) => {
        inputs.push(photo.toString('base64'));
        return { bytes: Uint8Array.of(1), costMicros: 1 }; // Source: Synthetic one-byte GLB and one-micro cost for the photo handoff.
      },
      emit: update => stages.push([propId, update.type]),
    });
  };
  return {
    session, id, requests, stages, inputs,
    request: (run: CodexRunner) => handleGen3dTextEvent({
      type: 'booth.gen3d.text.requested', id, description: 'A round stool',
    }, session, run),
    approve: (propId = id) => approveGen3dText(propId, session, start),
  };
}

const scenes: Array<{ id: string; title: string; check: (check: Check, seed: number) => Promise<void> }> = [
  { id: 'BOOTH-GEN3D-TEXT', title: 'One approved picture starts the photo flow', async check(check, seed) {
    const f = fixture(seed);
    check('before preview', (await f.approve()).status, 'invalid-photo');
    check('preview', (await f.request(async () => ({ status: 'ready', bytes: png }))).status, 'ready');
    check('requests before user approval', f.requests.slice(), []);
    check('wrong prop', (await f.approve('different-prop')).status, 'invalid-photo');
    check('approval', (await f.approve()).status, 'finished');
    check('repeat approval', (await f.approve()).status, 'invalid-photo');
    check('requests', f.requests, [`stool-${seed}`]);
    check('stages', f.stages, [[`stool-${seed}`, 'preview-ready'], [`stool-${seed}`, 'quality-ready']]);
  } },
  { id: 'BOOTH-GEN3D-TEXT-EDGES', title: 'Regenerate and cancel discard pending pictures', async check(check, seed) {
    const f = fixture(seed);
    for (const reason of ['missing', 'login', 'failed', 'timeout', 'oversize'] as const) {
      await f.request(async () => ({ status: 'ready', bytes: png }));
      const result = await f.request(async () => reason === 'oversize'
        ? { status: 'ready', bytes: new Uint8Array(textPolicy.maxBytes + 1) } // Source: First byte count over the policy limit.
        : { status: reason });
      check(reason, result, { status: reason });
      check('discarded preview', (await f.approve()).status, 'invalid-photo');
    }
    const pending = f.request(async () => ({ status: 'ready', bytes: png }));
    f.session.cancel(f.id);
    check('cancel', await pending, { status: 'cancelled' });
    check('cancelled preview', (await f.approve()).status, 'invalid-photo');
    check('photo requests', f.requests, []);
  } },
  { id: 'BOOTH-GEN3D-TEXT-EVENT', title: 'Synthetic event reaches the real text and photo handlers', async check(check, seed) {
    const f = fixture(seed);
    const result = await f.request(async prompt => {
      check('description in prompt', prompt.includes('A round stool'), true);
      return { status: 'ready', bytes: png };
    });
    const expectedPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
    check('preview bytes', result.status === 'ready' && Buffer.from(result.bytes).toString('base64'), expectedPng);
    await f.approve();
    check('photo stage inputs', f.inputs, [expectedPng, expectedPng]);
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
    }, ctx.seed);
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}));
