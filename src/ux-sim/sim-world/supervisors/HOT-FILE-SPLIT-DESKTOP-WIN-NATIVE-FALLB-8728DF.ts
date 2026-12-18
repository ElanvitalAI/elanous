import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import fallback from '../../../../graphs/policies/desktop-win-native-fallback.yaml';
import { nativeFallbackCodes, nativeFallbackPolicy } from '../../../../apps/desktop/src/first-run-win-native.js';
import type { SimWorldScenario } from '../types.js';

const id = 'HOT-FILE-SPLIT-DESKTOP-WIN-NATIVE-FALLB-8728DF';
const { fixture } = parse(readFileSync(new URL(`../../worlds/packs/supervisors/${id}.yaml`, import.meta.url), 'utf8'));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Windows native fallback keeps installer stages and vetoes shared failures',
  async run(ctx) {
    if ('install_progress' in fallback.desktop_win_native_fallback || 'add_wsl' in fallback.windows) {
      return { ok: false, diff: 'Installer progress or WSL prompt still belongs to the fallback policy' };
    }
    const policy = nativeFallbackPolicy();
    const stage = policy.installProgress.stages.find(row => row.prefix === fixture.stage);
    const accepted = nativeFallbackCodes(policy, fixture.blocked, false);
    const vetoed = nativeFallbackCodes(policy, fixture.sharedFailure, false);
    ctx.recorder.event('native-fallback', { accepted, vetoed, stage });
    if (stage?.percent !== fixture.percent) return { ok: false, diff: 'Installer stage changed' };
    if (accepted.join() !== fixture.blocked.join() || vetoed.length) {
      return { ok: false, diff: 'Windows fallback decision changed' };
    }
    return { ok: true };
  },
}];
