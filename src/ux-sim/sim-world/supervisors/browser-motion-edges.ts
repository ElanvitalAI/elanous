import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sessionToMotion } from '../../../browser-motion/session-to-motion.js';
import { syntheticMotionTools } from './browser-motion-tools.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

export async function motionEdge(ctx: SimWorldScenarioContext, fault: 'timeout' | 'duration', render = sessionToMotion) {
  const dir = join(ctx.universeRoot, 'motion');
  mkdirSync(dir, { recursive: true });
  const destination = join(dir, 'video.mp4');
  writeFileSync(destination, 'existing delivery');
  let error = '';
  try {
    await render({ id: 'edge-session', steps: [{ id: 'open', sentence: 'Open article' }] }, dir, true, syntheticMotionTools(fault));
  } catch (caught) { error = String(caught); }
  const preserved = readFileSync(destination, 'utf8') === 'existing delivery';
  const clean = readdirSync(dir).join(',') === 'video.mp4';
  ctx.recorder.event('browser.motion-edge', { fault, error, preserved, clean });
  const expected = fault === 'timeout' ? 'Motion render failed: synthetic render timeout' : 'Motion duration mismatch';
  return error.includes(expected) && preserved && clean ? { ok: true as const }
    : simWorldFailure(`Expected rejected ${fault}, preserved delivery and removed staging: ${JSON.stringify({ error, preserved, clean })}`);
}
export const simWorldScenarios: readonly SimWorldScenario[] = ['timeout', 'duration'].map(fault => ({
  id: `BROWSER-SCENE-C-${fault.toUpperCase()}`,
  title: `Failed ${fault} render preserves existing delivery and cleans staging`,
  run: ctx => motionEdge(ctx, fault as 'timeout' | 'duration'),
}));
