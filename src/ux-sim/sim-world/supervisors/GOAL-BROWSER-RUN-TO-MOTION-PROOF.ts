import { syntheticMotionTools } from './browser-motion-tools.js';
import { join } from 'node:path';
import { sessionToMotion, type BrowserSessionRecord } from '../../../browser-motion/session-to-motion.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SESSION: BrowserSessionRecord = {
  id: 'browser-session-1',
  steps: [
    { id: 'open', sentence: 'Open the product page' },
    { id: 'fill', sentence: 'Fill the vault handle', secret: true },
    { id: 'submit', sentence: 'Submit the form' },
  ],
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-RUN-TO-MOTION-PROOF',
  title: 'One browser session becomes a redacted storyboard and one Atelier Motion file',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'motion');
    const tools = syntheticMotionTools();
    let leaked = false;
    try {
      await sessionToMotion(SESSION, dir, false, tools);
      leaked = true;
    } catch {
      leaked = false;
    }
    if (leaked) return simWorldFailure('repair off still wrote a motion file');

    const made = await sessionToMotion(SESSION, dir, true, tools);
    const body = JSON.stringify(made.storyboard);
    const measured = tools.probeDuration(made.videoPath);
    const secretFree = !/secret|token|password|cookie|otp|vault handle/i.test(body);
    const shots = made.storyboard.shots.map(s => s.id).join(',');
    ctx.recorder.event('motion', { videoPath: made.videoPath, bytes: made.bytes, shots });
    if (made.bytes < 1 || shots !== 'open,submit' || !secretFree || measured.dur !== 30) {
      return simWorldFailure(`expected open,submit secret-free file, observed ${JSON.stringify({ shots, bytes: made.bytes, secretFree, body })}`);
    }
    return { ok: true };
  },
}];
