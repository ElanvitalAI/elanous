import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveStewardPolicy } from '../../../kit/pr-steward/tick.js';
import { spawnElanous } from '../../../instance/spawn-elanous.js';

/** External GitHub is the only simulated service; the two readers race for the real snapshot lock. */
export async function overlapAndLand(root: string) {
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, 'readers-'));
  try {
    const repo = join(dir, 'repo'); const bin = join(dir, 'bin'); const log = join(dir, 'gh.log');
    mkdirSync(repo); mkdirSync(bin);
    for (const args of [['init', '-q'], ['remote', 'add', 'origin', 'https://github.com/sim/demo.git']]) {
      const git = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
      if (git.status !== 0) throw new Error(git.stderr);
    }
    const gh = join(bin, 'gh');
    writeFileSync(gh, `#!/bin/sh\necho "$@" >> ${JSON.stringify(log)}\ncase "$1 $2" in\n  "pr list") sleep 0.3; echo '[{"number":731,"state":"OPEN","headRefOid":"${'a'.repeat(40)}","headRefName":"feature","baseRefName":"main","title":"Feature 731","body":"","isDraft":false,"labels":[{"name":"hold:review"}],"author":{"login":"sim"},"files":[]}]' ;;\n  *) echo '{}' ;;\nesac\n`, { mode: 0o755 });
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: dir, PATH: `${bin}:${process.env.PATH}`, ELANOUS_STATE_DIR: dir,
      ELANOUS_STATE_DIR_SOURCE: 'explicit', LAND_GRAPH_GH: gh, GH_REPO: 'sim/demo', ELANOUS_TRACK: 'OP' };
    delete env.ELANOUS_CONFIG_DIR;
    const overlapModule = new URL('../../../kit/feature-overlap/live.js', import.meta.url).pathname;
    const landModule = new URL('../../../cli/land-graph-cli.js', import.meta.url).pathname;
    const scripts = [
      `import { prepareOverlapWalk } from ${JSON.stringify(overlapModule)}; const w=prepareOverlapWalk({stateRoot:process.env.ELANOUS_STATE_DIR,repo:${JSON.stringify(repo)},gitFree:true}); console.log(JSON.stringify(w.cars.map(c=>c.p.number)));`,
      `import { readLandTickSnapshot } from ${JSON.stringify(landModule)}; const t=readLandTickSnapshot(process.env.ELANOUS_STATE_DIR,{}, {slug:'sim/demo',root:${JSON.stringify(repo)}}); console.log(JSON.stringify(t.prs.map(p=>p.number)));`,
    ];
    const collect = (child: ReturnType<typeof spawn>) => new Promise<string>((resolve, reject) => {
      let out = ''; let err = '';
      child.stdout!.on('data', b => { out += b; }); child.stderr!.on('data', b => { err += b; });
      child.on('error', reject); child.on('close', code => code === 0 ? resolve(out.trim()) : reject(new Error(`reader exit ${code}: ${JSON.stringify({ out, err })}`)));
    });
    const [overlap, land, triage] = await Promise.all([
      ...scripts.map(s => collect(spawn(process.execPath, ['-e', s], { env, stdio: ['ignore', 'pipe', 'pipe'] }))),
      collect(spawnElanous(['land', 'triage', 'run', '--no-fleet', '--json'], { stateDir: dir, env, stdio: ['ignore', 'pipe', 'pipe'] })),
    ]);
    const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : [];
    const ledger = join(dir, liveStewardPolicy()!.ledger);
    const steward = existsSync(ledger) ? readFileSync(ledger, 'utf8').trim().split('\n').map(s => JSON.parse(s)) : [];
    return { overlap: JSON.parse(overlap!), land: JSON.parse(land!), triage: JSON.parse(triage!), steward, calls };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
