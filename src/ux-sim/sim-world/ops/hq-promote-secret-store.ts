import { Database } from 'bun:sqlite';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { formatPromote, promoteHq, promoteLockRelease, type PromoteRunner } from '../../../hq/promote.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-PROMOTE-SECRET-STORE',
  title: 'HQ promotion preserves the target secret store after final sync',
  async run(ctx) {
    const host = `sim-target-${ctx.seed}`;
    const tag = '20261207-000000';
    const target = join(ctx.universeRoot, '.elanous-hqstate');
    const mirror = join(ctx.universeRoot, '.elanous-hqstate-mirror');
    const lock = join(target, 'secrets.json.lock');
    const store = join(target, 'secrets.json');
    const vault = join(target, 'vault', 'sealed');
    const release = join(target, 'release', 'features.sqlite');
    const generation = join(target, 'secret-sync.generation');
    const canary = 'synthetic-target-canary';
    const contents = (syncGeneration: number) => JSON.stringify({ version: 1, syncGeneration, secrets: { SIM_KEY: canary } });
    mkdirSync(join(target, 'vault'), { recursive: true });
    mkdirSync(join(mirror, 'release'), { recursive: true });
    mkdirSync(join(mirror, 'vault'));
    const db = new Database(join(mirror, 'release', 'features.sqlite'));
    try { db.run('create table features (id integer primary key)'); } finally { db.close(); }
    writeFileSync(join(mirror, '.mirror-applied'), `0 ${tag}\n`);
    writeFileSync(join(mirror, 'secrets.json'), '{"version":1,"secrets":{"MIRROR_ONLY":"synthetic-mirror-canary"}}');
    writeFileSync(join(mirror, 'vault', 'mirror-only'), 'synthetic-mirror-envelope');
    writeFileSync(store, contents(1), { mode: 0o600 });
    writeFileSync(vault, 'synthetic-target-envelope');
    writeFileSync(generation, '2\n');
    writeFileSync(lock, String(process.pid));

    const runner: PromoteRunner = {
      lease: () => ({ holder: host, generation: 1, expired: false }),
      run(_host, command) {
        // Exercise the production copy under an isolated HOME. The external
        // deployment, lease, and process-manager responses are synthetic.
        if (command.startsWith('HQ_PROMOTE_MIRROR_TAG=')) {
          const result = spawnSync('bash', ['-c', command], {
            encoding: 'utf8', timeout: 15_000,
            env: { PATH: process.env.PATH ?? '', HOME: ctx.universeRoot, NODE_ENV: 'test' },
          });
          return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? String(result.error ?? '') };
        }
        let stdout: string;
        if (command.includes('hq promote --help')) stdout = `host=${host}`;
        else if (command.startsWith('HQ_PROMOTE_MAX_AGE_SECONDS=')) stdout = JSON.stringify({ ok: true, tag, ageSeconds: 1, stale: false, dbs: 1, dbsOk: 1, lint: 0 });
        else if (command.startsWith('HQ_PROMOTE_HOST=')) stdout = `hq.hostName=${host}`;
        else if (command.includes('nexus run')) stdout = 'health=200 port=31416 pid=42 listener_pid=42';
        else if (command.includes('lsof control listener')) stdout = 'port=31416 available';
        else if (command.includes('steward mode rescue')) stdout = '{"mode":"rescue"}';
        else if (command === promoteLockRelease || command.includes('MCP entries=') || command.includes('index.html present')) stdout = 'OK';
        else throw new Error('unexpected promotion runner command');
        return { status: 0, stdout, stderr: '' };
      },
    };
    const promote = () => promoteHq(host, true, runner, { maxMirrorAgeSeconds: 60 });

    ctx.recorder.step('writer-lock-held');
    const busy = promote();
    const busyRefused = !busy.ok && busy.lines.at(-1)?.measurement.includes('secret store is busy') === true;
    const writerUntouched = existsSync(lock) && readFileSync(lock, 'utf8') === String(process.pid);
    ctx.recorder.event('secrets.promotion-busy', { refused: busyRefused, writerUntouched });
    if (!busyRefused || !writerUntouched || existsSync(release) || readFileSync(store, 'utf8') !== contents(1)) {
      return { ok: false, diff: 'Promotion did not preserve the active writer and target state.' };
    }

    ctx.recorder.step('generation-stale');
    unlinkSync(lock);
    const stale = promote();
    const staleRefused = !stale.ok && stale.lines.at(-1)?.measurement.includes('final sync required') === true;
    ctx.recorder.event('secrets.promotion-stale', { refused: staleRefused });
    if (!staleRefused || existsSync(lock) || existsSync(release) || readFileSync(store, 'utf8') !== contents(1)) {
      return { ok: false, diff: 'Promotion did not safely refuse the stale target generation.' };
    }

    ctx.recorder.step('final-sync-complete');
    writeFileSync(store, contents(2));
    const result = promote();
    const preserved = existsSync(store) && readFileSync(store, 'utf8') === contents(2)
      && (statSync(store).mode & 0o777) === 0o600
      && existsSync(vault) && readFileSync(vault, 'utf8') === 'synthetic-target-envelope'
      && existsSync(generation) && readFileSync(generation, 'utf8') === '2\n';
    const mirrorSecretsExcluded = !existsSync(join(target, 'vault', 'mirror-only'));
    const canaryRedacted = !formatPromote(result).includes(canary);
    ctx.recorder.event('secrets.promotion-complete', { ok: result.ok, preserved, mirrorSecretsExcluded, canaryRedacted });
    return result.ok && preserved && mirrorSecretsExcluded && canaryRedacted && existsSync(release) && !existsSync(lock)
      ? { ok: true }
      : { ok: false, diff: 'Promotion did not install mirrored state while retaining the synchronized target store and vault.' };
  },
}];
