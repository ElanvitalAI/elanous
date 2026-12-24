import { spawnSync } from 'node:child_process';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48660',
  title: 'The stale snapshot scene and its module remain available',
  async run(ctx) {
    const failures: string[] = [];
    const env = { ...process.env, ELANOUS_STATE_DIR: join(ctx.universeRoot, 'child'), ELANOUS_STATE_DIR_SOURCE: 'explicit' };
    const id = 'WORK-NEXT-STALE-PR-SNAPSHOT-CLAIMABLE-ZERO';
    for (const world of ['supervisors']) {
      const result = spawnElanousSync([`--test=${env.ELANOUS_STATE_DIR}`, 'sim', 'run', `${world}/${id}`, '--seeds', '1', '--json'], { stateDir: env.ELANOUS_STATE_DIR, env, encoding: 'utf8', timeout: 60000 });
      let receipt: { verdict?: string; totals?: { runs?: number; pass?: number }; events?: string[] } = {};
      try { receipt = JSON.parse(String(result.stdout)); } catch { /* reported below */ }
      if (result.status !== 0 || receipt.verdict !== 'green' || !receipt.totals?.runs || receipt.totals.pass !== receipt.totals.runs)
        failures.push(`${world}: expected a green measured scene, observed exit ${result.status}, verdict ${receipt.verdict ?? 'missing'}, runs ${receipt.totals?.runs ?? 0}, events ${JSON.stringify(receipt.events ?? [])}`);
    }
    const module = spawnSync(process.execPath, ['-e', "import('./src/ux-sim/sim-world/supervisors/work-next-stale-pr-snapshot-claimable-zero.ts').then(m => process.exit(m.simWorldScenarios?.[0]?.id === 'WORK-NEXT-STALE-PR-SNAPSHOT-CLAIMABLE-ZERO' ? 0 : 2)).catch(() => process.exit(1))"], { env, encoding: 'utf8', timeout: 30000 });
    if (module.status !== 0) failures.push(`module: expected the module to export the scene, observed exit ${module.status}`);
    // Each case has its own real checklist and runs the shipped CLI, not a fake swap.
    for (const [part, age] of [['C1', 90], ['E1-old', 901], ['E1-unreadable', -1]] as const) {
      const root = join(ctx.universeRoot, `cli-${part}`);
      const childEnv = { ...process.env, HOME: root, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' };
      mkdirSync(join(root, 'elanous-hq/seat-state/RES/evidence/PREGATE-GREEN'), { recursive: true });
      mkdirSync(join(root, 'review-results'), { recursive: true });
      mkdirSync(join(root, 'gh-governor'), { recursive: true });
      const now = Date.now();
      writeFileSync(join(root, 'gh-governor/cooldown.json'), JSON.stringify({ at: now, until: now + 600_000, durationSec: 600, reason: 'rate limit' }));
      for (const slug of ['cwd', 'joosung80_elanous-agent']) {
        const body = age < 0 ? '{broken' : JSON.stringify({ v: 1, slug: slug === 'cwd' ? null : 'joosung80/elanous-agent', fetchedAt: now - age * 1000, prs: [] });
        writeFileSync(join(root, 'gh-governor', `open-prs-${slug}.json`), body);
      }
      const setup = `import {setElanousConfigDir} from './src/elanous-config-dir.ts';
        import {addItem} from './src/release-loop/checklist.ts';
        setElanousConfigDir(process.env.ELANOUS_STATE_DIR);
        const p={kind:'sim',ref:'supervisors/COREFIX-48660',status:'new'};
        addItem('9.9.9',{id:'FREE-TEST',title:'Free cell src/kit/free.ts',priority:'P1',doneCriterion:'tests pass',dispatchKind:'code',contract:{contract:'goal-contract@1',sim:{device:'supervisors',status:'exists'},core:[{id:'C1',claim:'The fixture completes',security4:'none',proof:p}],edges:[{id:'E1',case:'older snapshot',expect:'pinned',proof:p}],universe:[{id:'U1',universe:'test',event:'snapshot event',proof:p}]}});`;
      const init = spawnSync(process.execPath, ['-e', setup], { env: childEnv, encoding: 'utf8', timeout: 30000 });
      const cli = spawnElanousSync([`--test=${root}`, 'work', 'next', '--seat', 'HAND-11', '--version', '9.9.9', '--json'], { stateDir: root, env: childEnv, encoding: 'utf8', timeout: 60000 });
      const read = spawnSync(process.execPath, ['-e', `import {setElanousConfigDir} from './src/elanous-config-dir.ts'; import {listChecklist} from './src/release-loop/checklist.ts'; setElanousConfigDir(process.env.ELANOUS_STATE_DIR); console.log(JSON.stringify(listChecklist('9.9.9').items.map(x=>({id:x.id,owner:x.owner ?? null}))));`], { env: childEnv, encoding: 'utf8', timeout: 30000 });
      let answer: any = {}, cells: any[] = [];
      try { answer = JSON.parse(String(cli.stdout)); cells = JSON.parse(read.stdout); } catch { /* recorded below */ }
      const owner = cells.find(c => c.id === 'FREE-TEST')?.owner;
      const expected = age === 90 ? { code: 0, owner: 'HAND-11', mode: 'stale-served' } : { code: 3, owner: null, mode: 'unreadable' };
      const valid = init.status === 0 && read.status === 0 && cli.status === expected.code && answer.code === expected.code && owner === expected.owner && answer.prFacts?.mode === expected.mode && (age === 90 || answer.prFacts?.note?.startsWith('open-PR facts unreadable'));
      if (!valid) failures.push(`${part}/U1: expected ${JSON.stringify(expected)} and ${age === 90 ? 'a real claim' : 'a reason'}, observed init=${init.status} cli=${cli.status} read=${read.status} owner=${JSON.stringify(owner)} answer=${JSON.stringify(answer)} initError=${JSON.stringify(init.stderr?.slice(-300))}`);
    }
    return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
  },
}];
