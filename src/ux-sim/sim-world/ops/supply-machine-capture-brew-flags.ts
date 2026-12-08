import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { captureMachineProfile } from '../../../cli/machine-capture.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

async function run(ctx: SimWorldScenarioContext, missing: boolean) {
  const bin = join(ctx.universeRoot, 'bin');
  const home = join(ctx.universeRoot, 'home');
  mkdirSync(bin, { recursive: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, '.zshrc'), 'sample');
  const calls = join(ctx.universeRoot, 'calls');
  const event = missing
    ? { missing: true as const }
    : { missing: false as const, inventory: { formulae: [{ full_name: 'vendor/tools/widget', installed: [{ version: '1.2.3' }, { version: '1.3.0' }] }, { full_name: 'other/tools/widget', installed: [{ version: '9.8.7' }] }], casks: [{ full_token: 'vendor/apps/widget-app', installed: '4.5.6' }, { full_token: 'other/apps/widget-app', installed: '7.8.9' }] } };
  ctx.recorder.event('brew.inventory.result', event);
  if (!event.missing) {
    const brew = join(bin, 'brew');
    writeFileSync(brew, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${calls}'\ncase "$*" in\n  'info --json=v2 --installed') printf '%s\\n' '${JSON.stringify(event.inventory)}' ;;\n  tap) printf '%s\\n' 'vendor/tools' ;;\n  *'--full-name'*'--versions'*) printf '%s\\n' 'Error: --full-name and --versions are mutually exclusive' >&2; exit 1 ;;\n  *) printf '%s\\n' 'invalid brew arguments' >&2; exit 1 ;;\nesac\n`);
    chmodSync(brew, 0o755);
  }
  const profile = captureMachineProfile({ platform: 'linux', home, path: bin });
  const actualCalls = missing ? [] : readFileSync(calls, 'utf8').trim().split('\n');
  const otherOk = profile.kind === 'machine-capture' && profile.dotfiles.some(file => file.path === '.zshrc' && file.sha256 === createHash('sha256').update('sample').digest('hex')) && profile.fonts.status === 'unsupported-platform';
  const ok = otherOk && (missing
    ? profile.packages.status === 'unavailable' && profile.packages.formulaeFailureClass === 'command-unavailable' && profile.packages.casksFailureClass === 'command-unavailable'
      && profile.packages.tapsFailureClass === 'command-unavailable' && profile.packages.formulae.length === 0 && profile.packages.casks.length === 0 && profile.packages.taps.length === 0
    : JSON.stringify(profile.packages.formulae) === JSON.stringify([{ name: 'vendor/tools/widget', version: '1.2.3 1.3.0' }, { name: 'other/tools/widget', version: '9.8.7' }])
      && JSON.stringify(profile.packages.casks) === JSON.stringify([{ name: 'vendor/apps/widget-app', version: '4.5.6' }, { name: 'other/apps/widget-app', version: '7.8.9' }])
      && profile.packages.status === 'captured' && JSON.stringify(actualCalls) === JSON.stringify(['info --json=v2 --installed', 'tap']));
  const detail = `packages=${JSON.stringify(profile.packages)} calls=${JSON.stringify(actualCalls)} other=${otherOk}`;
  ctx.recorder.event('brew.inventory.check', { ok, detail });
  return ok ? { ok: true as const } : { ok: false as const, diff: detail, reason: detail };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'MACHINE-CAPTURE-BREW-FLAGS-CORE', title: 'Homebrew names and installed versions', run: ctx => run(ctx, false) },
  { id: 'MACHINE-CAPTURE-BREW-FLAGS-EDGE', title: 'Homebrew absent', run: ctx => run(ctx, true) },
];
