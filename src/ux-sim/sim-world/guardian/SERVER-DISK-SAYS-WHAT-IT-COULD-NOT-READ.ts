// The shipped command on a made-up home, for the three kinds inside it. Only the home and docker are synthetic; one folder is really closed to the reader.
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import type { DiskMeasurement } from '../../../kit/hand-workspace/disk.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SERVER-DISK-SAYS-WHAT-IT-COULD-NOT-READ',
  title: 'The reading of a server\'s disk names a folder it could not open and gives its kind no size',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'home'), bin = join(ctx.universeRoot, 'bin'), closed = join(home, 'source', 'closed');
    for (const dir of [join(home, 'source', 'open'), closed, join(home, 'fleet-work', 'one'), bin]) mkdirSync(dir, { recursive: true });
    for (const file of [join(home, 'source', 'open', 'a'), join(closed, 'b'), join(home, 'fleet-work', 'one', 'c')]) writeFileSync(file, Buffer.alloc(12 * 1024 * 1024, 1));
    writeFileSync(join(bin, 'docker'), '#!/bin/sh\nprintf \'{"Type":"Images","Size":"10.7GB"}\\n\'\n', { mode: 0o755 });
    const read = (...more: string[]) => spawnElanousSync(['hand', 'workspace', 'disk', '--kind', 'work_folders', 'container_images', 'repositories', ...more], {
      stateDir: join(home, '.elanous'), env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH ?? ''}` }, encoding: 'utf8', timeout: 60_000,
    });
    const words = (run: ReturnType<typeof read>): string => String(run.stdout);
    const kind = (measured: DiskMeasurement, name: string) => measured.kinds.find(k => k.kind === name);
    chmodSync(closed, 0o000);
    try {
      const answer = read('--json');
      if (answer.status !== 0) return simWorldFailure('the command ended with an error', `${answer.stdout}${answer.stderr}`);
      const seen = JSON.parse(words(answer)) as DiskMeasurement;
      ctx.recorder.event('disk.kinds', { kinds: seen.kinds.map(k => ({ kind: k.kind, gb: k.gb })) });
      const source = kind(seen, 'repositories');
      if (source?.gb !== null || source.atLeastGb !== 0.01 || !source.unread?.some(path => path.startsWith(closed)) || seen.unnamed !== null) {
        return simWorldFailure('a closed folder must be named and its kind must have no size', `observed ${JSON.stringify({ source, unnamed: seen.unnamed })}`);
      }
      if (kind(seen, 'work_folders')?.gb !== 0.01 || kind(seen, 'container_images')?.gb !== 9.97) return simWorldFailure('the kinds that were read keep their sizes', JSON.stringify(seen.kinds));
      const said = words(read());
      if (!said.includes(`could not be read: ${closed}`) || !said.includes('repositories: not measured')) return simWorldFailure('the printed answer must say it too', said);
    } finally { chmodSync(closed, 0o755); }
    const open = JSON.parse(words(read('--json'))) as DiskMeasurement;
    if (kind(open, 'repositories')?.gb !== 0.02) return simWorldFailure('once open, the kind has its size', JSON.stringify(kind(open, 'repositories')));
    return { ok: true };
  },
}];
