import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { motionEditableDelivery, validateMotionDelivery, type MotionProject, type MotionRenderer } from '../../../video-pipeline/recipes/motion-editable.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MOTION-EDITABLE-SOURCE-PROOF',
  title: 'A color edit renders only its scene and delivers editable source with provenance and cost',
  async run({ universeRoot, recorder }) {
    const rendered: string[] = [];
    let renderTicks = 0;
    // Synthetic decoded RGB frames, not a codec/AV-provider quality claim.
    const renderer: MotionRenderer = {
      revision: 'synthetic-rgb@1',
      async scene(html, _seconds, dir) {
        rendered.push(html); renderTicks += 10;
        recorder.event('motion.synthetic-render', { html });
        const color = /#[0-9a-f]{6}/i.exec(html)?.[0];
        if (!color) throw new Error('Fixture has no color.');
        const pixels = Buffer.from(color.slice(1), 'hex');
        const out = join(dir, 'frame.rgb'); writeFileSync(out, pixels); return out;
      },
      async compose(clips, dir) {
        const out = join(dir, 'master.mp4');
        writeFileSync(out, Buffer.concat(clips.map(clip => readFileSync(clip)))); return out;
      },
    };
    const project: MotionProject = { schema: 'motion-project@1', engine: 'hyperframes', rights: 'own',
      tokens: { brand: '#112233' }, shotlist: { schema: 'shotlist@1', title: 'Synthetic color cards' },
      scenes: Array.from({ length: 5 }, (_, i) => ({ id: `scene-${i}`, seconds: 1, file: `scene-${i}.html` })),
    };
    for (let i = 0; i < 5; i++) writeFileSync(join(universeRoot, `scene-${i}.html`),
      `<div id="scene-${i}" style="background:${i === 0 ? '{{brand}}' : '#445566'}"></div>`);
    const input = join(universeRoot, 'project.json');
    const recipe = motionEditableDelivery(renderer);
    const run = () => recipe({ workdir: universeRoot, state: { motion_project: input }, log: recorder.event.bind(recorder) });
    const store = () => writeFileSync(input, JSON.stringify(project));
    store(); const first = await run();
    if (first.outcome !== 'ok') return { ok: false, diff: JSON.stringify(first) };
    const firstDir = String(first.produced!.motion_delivery);
    validateMotionDelivery(firstDir);
    const before = readFileSync(join(firstDir, 'master.mp4'));
    const fullTicks = renderTicks;
    rendered.length = 0; renderTicks = 0;
    project.tokens.brand = '#aabbcc'; store();
    recorder.event('motion.synthetic-token-edit', { token: 'brand', value: '#aabbcc' });
    const second = await run();
    if (second.outcome !== 'ok') return { ok: false, diff: JSON.stringify(second) };
    const secondDir = String(second.produced!.motion_delivery);
    validateMotionDelivery(secondDir);
    const after = readFileSync(join(secondDir, 'master.mp4'));
    if (rendered.length !== 1 || renderTicks / fullTicks >= 0.3 ||
        after.subarray(0, 3).toString('hex') !== 'aabbcc' || !before.subarray(3).equals(after.subarray(3)) ||
        JSON.stringify(second.produced!.reused_scenes) !== JSON.stringify(['scene-1', 'scene-2', 'scene-3', 'scene-4'])) {
      return { ok: false, diff: 'Token edit did not isolate scene-0 or preserve unaffected frame bytes.' };
    }
    const simulatedRenderRatio = renderTicks / fullTicks;
    // A delivered project is independently editable and rebuildable without the original input.
    const shipped = JSON.parse(readFileSync(join(secondDir, 'source/project.json'), 'utf8'));
    if (shipped.tokens.brand !== '#aabbcc') return { ok: false, diff: 'Delivery lost edited source.' };
    const replay = await recipe({ workdir: join(universeRoot, 'replay'),
      state: { motion_project: join(secondDir, 'source/project.json') }, log: () => {} });
    if (replay.outcome !== 'ok' || !readFileSync(join(String(replay.produced!.motion_delivery), 'master.mp4')).equals(after)) {
      return { ok: false, diff: 'Delivered source cannot rebuild independently.' };
    }
    rmSync(join(secondDir, 'source/scene-0.html'));
    let rejected = false;
    try { validateMotionDelivery(secondDir); } catch { rejected = true; }
    if (!rejected) return { ok: false, diff: 'Missing source accepted as delivered.' };
    for (const engine of ['remotion', 'fish-speech', 'audiocraft-weights']) {
      project.engine = engine; store();
      if ((await run()).outcome !== 'needs-human') return { ok: false, diff: `License bypass: ${engine}` };
    }
    project.engine = 'hyperframes'; project.rights = 'unconsented' as MotionProject['rights']; store();
    if ((await run()).outcome !== 'needs-human') return { ok: false, diff: 'Consent bypass.' };
    recorder.event('motion.proof', { rendered: 1, reused: 4, simulatedRenderRatio,
      apiUsd: 0, processLifecycle: 'Not applicable: synthetic in-process renderer; no child process changes.' });
    return { ok: true };
  },
}];
