// Drive the existing login scene, including its real PWA-environment compiler check.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as loginScenes } from './SPOT-REFUSES-A-LOGIN.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-EF14AAD36A571C95004B4D16-PROOF',
  title: 'Spot login scene passes the PWA typecheck without disturbing unrelated work',
  async run(ctx) {
    const hq = join(ctx.universeRoot, 'hq');
    mkdirSync(hq, { recursive: true });
    const unrelated = join(hq, 'unrelated-pr.txt');
    writeFileSync(unrelated, 'unrelated change remains intact\n');
    const login = loginScenes.find(scene => scene.id === 'SPOT-REFUSES-A-LOGIN');
    if (!login) return simWorldFailure('The spot login scene was not found');
    const result = await login.run(ctx);
    if (!result.ok) return result;
    if (readFileSync(unrelated, 'utf8') !== 'unrelated change remains intact\n') return simWorldFailure('Unrelated change was altered');
    ctx.recorder.event('spot-login-typecheck', { result: 'passed', unrelated: 'intact' });
    return { ok: true };
  },
}];
