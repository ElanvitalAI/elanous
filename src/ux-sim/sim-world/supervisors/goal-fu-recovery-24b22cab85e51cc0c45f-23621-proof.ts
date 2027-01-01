import { chmodSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { materializeCowTree } from '../../../worker/capsule-cow.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-24B22CAB85E51CC0C45F-23621-PROOF',
  title: 'Interrupted COW copy leaves no dependency link collision',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'cow-proof');
    const lower = join(root, 'lower'), bin = join(root, 'bin');
    mkdirSync(lower, { recursive: true }); mkdirSync(bin);
    mkdirSync(join(root, 'deps', 'node_modules'), { recursive: true });
    writeFileSync(join(lower, 'source.txt'), 'original\n');
    symlinkSync('../deps/node_modules', join(lower, 'node_modules'));
    // Fake only the external copy device: it leaves the same link and reports failure.
    writeFileSync(join(bin, 'cp'), '#!/bin/sh\nfor last; do :; done\n[ -d "$last" ] && ln -s ../deps/node_modules "$last/node_modules"\nexit 1\n');
    chmodSync(join(bin, 'cp'), 0o755);
    const previousPath = process.env.PATH;
    process.env.PATH = `${bin}${delimiter}${previousPath ?? ''}`;
    try {
      const cow = await materializeCowTree(lower, join(root, 'body'), { backend: 'copy' });
      if (cow.backend !== 'copy' || readFileSync(join(cow.dir, 'source.txt'), 'utf8') !== 'original\n' || readlinkSync(join(cow.dir, 'node_modules')) !== '../deps/node_modules')
        return simWorldFailure('Fallback did not preserve the complete source and dependency link', 'copy incomplete');
      ctx.recorder.event('cow-fallback', { backend: cow.backend, dependencyLink: readlinkSync(join(cow.dir, 'node_modules')) });
      await cow.cleanup();
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`Interrupted copy fallback failed: ${String(error)}`, 'copy fallback failed');
    } finally {
      if (previousPath === undefined) delete process.env.PATH; else process.env.PATH = previousPath;
    }
  },
}];
