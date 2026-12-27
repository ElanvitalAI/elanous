import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { SimWorldScenario } from '../types.js';

const id = 'HOT-FILE-SPLIT-LAND-GRAPH-CLI-C0C3B2-R2';
const { fixture } = parse(readFileSync(new URL(`../../worlds/packs/supervisors/${id}.yaml`, import.meta.url), 'utf8')) as {
  fixture: { hosts: [string, string]; attempt: number; pr: number; incomplete: string; completed: string };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Land CLI rotates lanes and ignores an incomplete replay attempt',
  async run({ universeRoot, recorder }) {
    const cli = await import('../../../cli/land-graph-cli.js');
    const lane = cli.ratchetEnv(fixture.hosts, fixture.attempt);
    const attempt = `coach-land-${fixture.pr}`;
    writeFileSync(join(universeRoot, `${attempt}.out`), fixture.incomplete);
    writeFileSync(join(universeRoot, `${attempt}b.out`), fixture.completed);
    const reads: number[] = [];
    const rows = cli.replayDay(universeRoot, pr => { reads.push(pr); return []; });
    recorder.event('land-replay', { lane, reads, rows });
    const [row] = rows;
    if (lane.LAND_RATCHET_HOST !== fixture.hosts[1] || lane.LAND_RATCHET_FALLBACK !== fixture.hosts[0] ||
        reads.length !== 1 || reads[0] !== fixture.pr || rows.length !== 1 || row?.attempt !== `${attempt}b` ||
        row.actual !== 'MERGED' || row.graph !== 'land' || !row.match) {
      return { ok: false, diff: JSON.stringify({ lane, reads, rows }) };
    }
    const hosts = await import('../../../cli/land-graph-hosts.js');
    const replay = await import('../../../cli/land-graph-replay.js');
    return cli.ratchetEnv === hosts.ratchetEnv && cli.replayDay === replay.replayDay
      ? { ok: true } : { ok: false, diff: 'CLI bypasses the extracted host or replay module' };
  },
}];
