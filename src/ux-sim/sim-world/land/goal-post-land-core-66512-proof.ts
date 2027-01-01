// Exercise the existing land-hold scene with Git that requires the bare repository's parent to exist (#66512).
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { simWorldScenarios as landHold } from './train-honor-land-hold.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-66512-PROOF',
  title: 'Land hold initializes its origin with a missing parent',
  async run(ctx) {
    const bin = join(ctx.universeRoot, 'bin');
    mkdirSync(bin, { recursive: true });
    const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
    const wrapper = join(bin, 'git');
    writeFileSync(wrapper, `#!/bin/sh\nif [ "$1" = init ] && [ "$2" = -q ] && [ "$3" = --bare ]; then\n  [ -d "$(dirname "$4")" ] || { echo 'missing bare repository parent' >&2; exit 1; }\nfi\nexec ${JSON.stringify(realGit)} "$@"\n`, { mode: 0o755 });
    const missing = join(ctx.universeRoot, 'probe', 'sim', 'origin.git');
    const probe = spawnSync(wrapper, ['init', '-q', '--bare', missing], { encoding: 'utf8' });
    if (probe.status !== 1 || !probe.stderr.includes('missing bare repository parent') || existsSync(missing))
      return { ok: false, diff: 'strict Git did not refuse a missing parent' };
    const previousPath = process.env.PATH;
    process.env.PATH = `${bin}${delimiter}${previousPath ?? ''}`;
    try {
      for (const [name, preexisting] of [['fresh', false], ['existing', true]] as const) {
        const root = join(ctx.universeRoot, name);
        mkdirSync(preexisting ? join(root, 'sim') : root, { recursive: true });
        if (existsSync(join(root, 'sim')) !== preexisting)
          return { ok: false, diff: `${name}: unexpected initial sim directory` };
        const outcome = await landHold[0]!.run({ ...ctx, universeRoot: root });
        if (!outcome.ok) return { ok: false, diff: `${name}: land-hold failed: ${outcome.diff}` };
        if (!existsSync(join(root, 'sim', 'origin.git', 'HEAD')))
          return { ok: false, diff: `${name}: bare origin was not initialized` };
      }
    } finally {
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
    }
    return { ok: true };
  },
}];
