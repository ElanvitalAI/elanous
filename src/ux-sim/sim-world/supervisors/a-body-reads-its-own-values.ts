// A-BODY-READS-ITS-OWN-VALUES — S: since #62173 a body may not read a value that is meant for headquarters. C: the whole file was judged, not the
// value that was read, so on 12-30 no body on a new version could start on a server, and a child harness on anybody's computer could not read
// which AI it may use. A: only the value that is asked for by name is judged.
// Real: the shipped registry and policies, `opsNumber`, the push check a body installs, the AI account file, the mix, the workspace clean-up, in a process of its own.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { readOpsRegistry } from '../../../kit/ops-values/registry.js';
import type { SimWorldScenario } from '../types.js';

const HQ_KEY = 'fleet-conductor.yaml#repair.facts_kept_max';
/** Every mark that makes a process a body, and none. */
const MARKS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  none: {}, child: { ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness' }, batch: { FLEET_BATCH_WORK: '/work' }, capsule: { ELANOUS_CAPSULE_PROD_DISPATCH: '1' },
};
const WALK = `
  const at = p => import(${JSON.stringify(pathToFileURL(resolve('src')).href)} + '/' + p);
  const tell = async f => { try { return await f(); } catch (e) { return String(e).slice(0, 200); } };
  const { opsNumber } = await at('kit/ops-values/reader.ts'), { capsulePushSetup } = await at('worker/capsule-pre-push.ts');
  console.log('WALK ' + JSON.stringify({
    values: await tell(() => [opsNumber('fleet-conductor.yaml#foreign_pr.file_cap'), opsNumber('fleet-conductor.yaml#foreign_pr.extra_files'), opsNumber('subagent-relay.yaml#max_legs'), opsNumber('capsule-snapshot-pool.yaml#ttl_ms')].every(Number.isFinite)),
    push: await tell(() => capsulePushSetup().includes('capsule-hooks')),
    account: await tell(async () => !!(await at('kit/resource-facts/llm-pack-reader.ts')).loadLlmPack().raw),
    mix: await tell(async () => { const m = (await at('kit/resource-facts/llm-mix.ts')).loadMix(); return m.errors[0] ?? !!m.policy; }),
    cleanUp: await tell(async () => (await at('worker/capsule-workspace-gc.ts')).workspaceGcPolicy().yellow > 0),
    hq: await tell(() => Number.isFinite(opsNumber(${JSON.stringify(HQ_KEY)}))),
  }));`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-BODY-READS-ITS-OWN-VALUES', title: 'A body reads its values from a file that also holds one for headquarters',
  async run(ctx) {
    const keys = readOpsRegistry(resolve('graphs/policies/ops-values.yaml')).keys, hqOnly = (file: string) => keys.filter(k => k.file === file).map(k => k.reach === 'headquarters');
    const beside = hqOnly('fleet-conductor.yaml').includes(true) && hqOnly('fleet-conductor.yaml').includes(false) && hqOnly('llm/review.yaml').includes(true);
    const seen: Record<string, unknown> = {};
    for (const [mark, env] of Object.entries(MARKS)) {
      const home = mkdtempSync(join(ctx.universeRoot, `${mark}-`)), state = join(home, 'state'); mkdirSync(state);
      const r = spawnSync(process.execPath, ['-e', WALK], { cwd: process.cwd(), encoding: 'utf8', timeout: 60_000,
        env: { PATH: process.env.PATH, HOME: home, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit', NODE_ENV: 'production', ...env } });
      const line = r.stdout.split('\n').find(l => l.startsWith('WALK ')), said = r.stderr || String(r.error);
      seen[mark] = line ? JSON.parse(line.slice(5)) : `no answer: ${said.slice(-300)}`;
    }
    ctx.recorder.event('body-values', { beside, seen });
    const reads = { values: true, push: true, account: true, mix: true, cleanUp: true };
    const refused = { ...reads, hq: `Error: ops-values.yaml: server body cannot read headquarters-only value: ${HQ_KEY}` };
    const want = { none: { ...reads, hq: true }, child: refused, batch: refused, capsule: refused };
    return beside && isDeepStrictEqual(seen, want) ? { ok: true } : { ok: false, diff: JSON.stringify({ beside, seen }) };
  },
}];
