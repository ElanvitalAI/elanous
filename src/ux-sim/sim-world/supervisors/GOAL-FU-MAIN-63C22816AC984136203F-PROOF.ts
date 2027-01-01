import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { elsHostName, elsSocketPath } from '../../../els/protocol.js';
import { createViews } from '../../../kit/hq-query-gate/views.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-63C22816AC984136203F-PROOF',
  title: 'HQ side listing includes build counts for live Elanous panes',
  async run(ctx) {
    // Unix sockets require short paths on systems with a long universeRoot.
    const base = ctx.universeRoot.length < 55 ? join(ctx.universeRoot, 'hq-count') : mkdtempSync(join(tmpdir().length > 60 ? '/tmp' : tmpdir(), 'hq-count-'));
    const state = join(base, 'state');
    mkdirSync(join(state, 'els'), { recursive: true });
    const previous = process.env.ELANOUS_STATE_DIR;
    const previousSource = process.env.ELANOUS_STATE_DIR_SOURCE;
    process.env.ELANOUS_STATE_DIR = state;
    process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
    let populated = true;
    const server = Bun.listen({ unix: elsSocketPath(), socket: { data(s) {
      const panes = populated ? [
        { address: 'w/t/1', kind: 'eln', state: 'running' },
        { address: 'w/t/2', kind: 'eln', state: 'running' },
        { address: 'w/t/3', kind: 'eln', state: 'running' },
        { address: 'w/t/4', kind: 'eln', state: 'exited' },
        { address: 'w/t/5', kind: 'shell', state: 'running' },
      ] : [];
      s.end(JSON.stringify({ exitCode: 0, message: JSON.stringify({ workspaces: [], tabs: [], panes }) }) + '\n');
    } } });
    const views = createViews();
    try {
      for (let n = 0; n < 3; n++) {
        if (n === 2) populated = false;
        const answer = await views.read({ query: 'side-ls', fresh: true });
        if (answer.kind !== 'answered') return simWorldFailure(`side-ls not answered: ${answer.kind}`);
        const counts = JSON.parse(answer.stdout).buildCounts;
        const actual = counts?.hosts?.[elsHostName()];
        ctx.recorder.event('side-ls.build-counts', { actual, desired: counts?.desired, iteration: n });
        if (!actual || actual.new !== 0 || actual.old !== 0 || actual.unknown !== (n === 2 ? 0 : 3))
          return simWorldFailure(`unexpected build counts at ${n}: ${JSON.stringify(counts)}`);
      }
      return { ok: true } as const;
    } finally {
      views.close();
      server.stop(true);
      if (previous === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previous;
      if (previousSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = previousSource;
      rmSync(base, { recursive: true, force: true });
    }
  },
}];
