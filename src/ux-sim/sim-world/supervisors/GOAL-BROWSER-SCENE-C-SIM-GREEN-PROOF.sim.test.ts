import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { storyboardFromSession } from '../../../browser-motion/session-to-motion.js';
import type { SimWorldScenarioContext } from '../types.js';
import { motionEdge } from './browser-motion-edges.js';
import { sceneC } from './GOAL-BROWSER-SCENE-C-SIM-GREEN-PROOF.js';

const dirs: string[] = [];
const root = () => { const dir = mkdtempSync(join(tmpdir(), 'scene-c-')); dirs.push(dir); return dir; };
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

test('Scene C is GREEN through the registered pack and pinned expectation', async () => {
  const parent = root();
  const id = 'GOAL-BROWSER-SCENE-C-SIM-GREEN-PROOF';
  const result = await runSimKit({ ref: `supervisors/${id}`, seeds: [1], engine: 'graph', isolate: 'inline', parent,
    publish: () => null, sourceHead: null, isolationDeps: { lockParent: parent, portFree: async () => true } });
  expect(result.receipt.why).toEqual([]);
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual([id, 'BROWSER-SCENE-C-TIMEOUT', 'BROWSER-SCENE-C-DURATION']);
}, 240_000);

test('same scene is RED with the old text-file renderer (repair off)', async () => {
  const ctx = { universeRoot: root(), seed: 1, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
  const result = await sceneC(ctx, (session, dir) => {
    // Pre-repair renderer: the actual former text artifact, never a synthetic success receipt.
    const storyboard = storyboardFromSession(session, true);
    mkdirSync(dir, { recursive: true });
    const videoPath = join(dir, 'video.motion.txt');
    const body = [`ATELIER-MOTION session=${session.id}`, ...storyboard.shots.map((s, i) => `${i + 1}. ${s.id} ${s.sentence}`), ''].join('\n');
    writeFileSync(videoPath, body);
    return { storyboard, videoPath, bytes: Buffer.byteLength(body) };
  });
  expect(result.ok).toBe(false);
  expect(JSON.stringify(result)).toContain('decoded 30-second video');
}, 60_000);

for (const fault of ['timeout', 'duration'] as const) {
  test(`${fault} edge is RED when the media-port wiring is removed`, async () => {
    const ctx = { universeRoot: root(), recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    const result = await motionEdge(ctx, fault, async (session, dir) => {
      const storyboard = storyboardFromSession(session, true);
      const videoPath = join(dir, 'video.mp4');
      writeFileSync(videoPath, 'unchecked legacy output');
      return { storyboard, videoPath, bytes: 23 };
    });
    expect(result.ok).toBe(false);
  });
}
