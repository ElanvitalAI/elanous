import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { motionEditableDelivery, validateMotionDelivery, type MotionProject } from './motion-editable.js';

test('editable delivery repairs damaged cache and preserves prior deliveries after render failure', async () => {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'motion-cache-test-'));
  try {
    const input = join(root, 'project.json'), scene = join(root, 'card.html');
    const project: MotionProject = { schema: 'motion-project@1', engine: 'hyperframes', rights: 'consenting',
      tokens: { brand: '#112233' }, scenes: [{ id: 'card', file: 'card.html', seconds: 1 }], shotlist: { title: 'Card' } };
    writeFileSync(input, JSON.stringify(project)); writeFileSync(scene, '<div>{{brand}}</div>');
    let calls = 0, fail = false;
    const recipe = motionEditableDelivery({ revision: 'fixture@1',
      async scene(html, _seconds, dir) {
        calls++; if (fail) throw new Error('Synthetic renderer unavailable');
        const path = join(dir, 'frame'); writeFileSync(path, html); return path;
      },
      async compose(clips, dir) { const path = join(dir, 'master.mp4'); writeFileSync(path, readFileSync(clips[0]!)); return path; },
    });
    const run = () => recipe({ workdir: root, state: { motion_project: input }, log: () => {} });
    const first = await run(); expect(first.outcome).toBe('ok');
    const delivered = String(first.produced!.motion_delivery);
    expect((await run()).produced!.rendered_scenes).toEqual([]);
    project.tokens.unused = '#ffffff'; writeFileSync(input, JSON.stringify(project));
    expect((await run()).produced!.rendered_scenes).toEqual([]);
    const key = readdirSync(join(root, 'motion-cache'))[0]!;
    writeFileSync(join(root, 'motion-cache', key, 'scene.mp4'), 'corrupted');
    expect((await run()).produced!.rendered_scenes).toEqual(['card']);
    expect(calls).toBe(2);
    writeFileSync(scene, '<span>{{brand}}</span>');
    expect((await run()).produced!.rendered_scenes).toEqual(['card']);
    fail = true; project.tokens.brand = '#abcdef'; writeFileSync(input, JSON.stringify(project));
    expect((await run()).outcome).toBe('needs-human');
    validateMotionDelivery(delivered);
    expect(readdirSync(root).some(name => name.startsWith('motion-stage-'))).toBe(false);
    fail = false; writeFileSync(scene, '<img src="outside.png">');
    expect((await run()).outcome).toBe('needs-human');
    writeFileSync(scene, '<div>{{missing}}</div>');
    expect((await run()).outcome).toBe('needs-human');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
