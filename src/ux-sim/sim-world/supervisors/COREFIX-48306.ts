import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildShipInput, liveShipToHq, loadFleetConductorPolicy, type ConductorDeps, type ShipTicketJob } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadMissionHarvestPolicy } from '../../../kit/fleet-conductor/mission-harvest.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48306', title: 'HQ ships only the worker-checked mission head',
  async run(ctx) {
    const errors: string[] = [];
    for (const mode of ['mission', 'adopted'] as const) {
      const root = mkdtempSync(join(ctx.universeRoot, 'ship-check-'));
      const pad = join(root, 'pad'), worker = join(pad, mode), origin = join(root, 'origin.git'), hq = join(root, 'hq'), ssh = join(root, 'ssh'), trace = join(root, 'trace');
      const env = { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid', ELANOUS_TSC_SLOTS: '0', ELANOUS_TSC_BASE_CACHE_DIR: join(root, 'cache') };
      const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      try {
        mkdirSync(worker, { recursive: true }); mkdirSync(origin); git(origin, 'init', '-q', '--bare', '-b', 'main'); git(worker, 'init', '-q', '-b', 'main');
        mkdirSync(join(worker, 'src')); writeFileSync(join(worker, '.gitignore'), 'node_modules\nscripts\n');
        for (const dir of ['scripts', 'node_modules']) symlinkSync(resolve(import.meta.dir, '../../../..', dir), join(worker, dir));
        for (const name of ['tsconfig', 'tsconfig.gate', 'tsconfig.pwa-env']) writeFileSync(join(worker, name + '.json'), JSON.stringify({ compilerOptions: { types: [], skipLibCheck: true }, include: ['src/**/*.ts'] }));
        const file = join(worker, 'src/change.ts'); writeFileSync(file, 'const count: number = 1;\n'); git(worker, 'add', '.'); git(worker, 'commit', '-qm', 'base'); const base = git(worker, 'rev-parse', 'HEAD');
        git(worker, 'remote', 'add', 'origin', origin); git(worker, 'push', '-q', 'origin', 'main', 'HEAD:refs/heads/fleet/cell'); git(root, 'clone', '-q', origin, hq);
        git(worker, 'checkout', '-qb', 'fleet/cell'); writeFileSync(file, 'const count: number = "bad";\n'); git(worker, 'commit', '-qam', 'broken'); const redHead = git(worker, 'rev-parse', 'HEAD');
        const actualCheck = spawnSync('bun', ['run', 'scripts/ci-typecheck-changed.ts', '--local'], { cwd: worker, env: { ...env, TSC_BASE_REF: base }, encoding: 'utf8', timeout: 120000 });
        if (actualCheck.status === 0 || !(actualCheck.stdout + actualCheck.stderr).includes('TS2322')) { errors.push(`${mode} fixture: expected real TS2322 RED, observed ${actualCheck.status} ${(actualCheck.stdout + actualCheck.stderr).slice(-500)}`); continue; }
        writeFileSync(ssh, `#!/bin/sh\nwhile [ $# -gt 1 ]; do shift; done\necho "$1" >> '${trace}'\ncd '${pad}' && eval "$1"\n`); chmodSync(ssh, 0o755);
        const shipped = loadFleetConductorPolicy(); const policy = { ...shipped, placement: { ...shipped.placement, remoteRepo: '~/' + mode }, ship: { ...shipped.ship, gitSsh: ssh, labels: [] } };
        let made = 0; const gh = ((args: string[]) => ({ ok: true, stdout: Buffer.from(args[1] === 'list' ? (mode === 'adopted' && args.includes('all') ? JSON.stringify([{ number: 77, url: 'https://github.com/acme/repo/pull/77', state: 'OPEN', headRefOid: base }]) : '[]') : (made++, 'https://github.com/acme/repo/pull/77')), stderr: Buffer.from('') })) as NonNullable<Parameters<typeof liveShipToHq>[3]>;
        const deps = { policy, missionHarvest: loadMissionHarvestPolicy(), ports: { shipToHq: () => ({ ok: false, detail: 'not called' }) } } as unknown as ConductorDeps;
        const job = { host: 'pad', repo: '~/' + mode, branch: 'fleet/cell', goalId: 'CELL', title: 'fixture', version: '0.4.27', priority: 'P0', summary: 'done', repairLines: [], invalid: false, mission: { seat: 'OP' } } as unknown as ShipTicketJob;
        const ship = () => { const built = buildShipInput(deps, job); if (!built.ok) throw Error(built.detail); return liveShipToHq(built.input, policy, hq, gh); };
        const oldSlots = process.env.ELANOUS_TSC_SLOTS, oldCache = process.env.ELANOUS_TSC_BASE_CACHE_DIR;
        process.env.ELANOUS_TSC_SLOTS = '0'; process.env.ELANOUS_TSC_BASE_CACHE_DIR = join(root, 'cache');
        try {
          const red = ship(), afterRed = git(origin, 'rev-parse', 'refs/heads/fleet/cell');
          if (red.ok || afterRed !== base || made !== 0 || (!red.ok && !red.detail.includes('TS2322'))) errors.push(`C1/U1 ${mode}: expected RED TS2322 returned, existing head ${base} and no PR created; observed ${JSON.stringify({ red, afterRed, made, redHead })}`);
          if (red.ok || afterRed !== base) errors.push(`E1 RED ${mode}: expected broken head not published, observed ${JSON.stringify({ red, afterRed, base })}`);
          const workerTrace = existsSync(trace) ? readFileSync(trace, 'utf8') : '';
          if (!workerTrace.includes('scripts/ci-typecheck-changed.ts --local') || !workerTrace.includes(redHead)) errors.push(`U1 worker ${mode}: expected worker changed-tsc for fetched ${redHead}, observed ${JSON.stringify(workerTrace)}`);
          writeFileSync(file, 'const count: number = 2;\n'); git(worker, 'commit', '-qam', 'fixed'); const greenHead = git(worker, 'rev-parse', 'HEAD');
          const green = ship(), afterGreen = git(origin, 'rev-parse', 'refs/heads/fleet/cell');
          if (!green.ok || afterGreen !== greenHead || made !== (mode === 'mission' ? 1 : 0) || green.pr !== 77) errors.push(`E1 ${mode}: expected green head ${greenHead} pushed and ${mode === 'mission' ? 'one new PR' : 'existing PR 77'}; observed ${JSON.stringify({ green, afterGreen, made })}`);
        } finally { if (oldSlots === undefined) delete process.env.ELANOUS_TSC_SLOTS; else process.env.ELANOUS_TSC_SLOTS = oldSlots; if (oldCache === undefined) delete process.env.ELANOUS_TSC_BASE_CACHE_DIR; else process.env.ELANOUS_TSC_BASE_CACHE_DIR = oldCache; }
      } catch (e) { errors.push(`${mode} fixture: expected completed scene, observed ${String(e).replaceAll('\n', ' ')}`); }
      finally { rmSync(root, { recursive: true, force: true }); }
    }
    return errors.length ? simWorldFailure(errors.join('\u2028')) : { ok: true };
  },
}];
