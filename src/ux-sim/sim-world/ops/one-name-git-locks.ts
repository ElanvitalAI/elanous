// The guardian's clean-up of old git locks did nothing in runs that were given the real folder of the operating house. It works again, so it must spare what is alive.
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { shortHost } from '../../../kit/reap/index.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONE-NAME-GIT-LOCKS', title: 'Under the real folder the clean-up of old git locks works again: only an old lock nobody uses in our own repository goes, with a copy kept',
  run: async ({ universeRoot, recorder }) => {
    const home = join(universeRoot, 'home'), real = join(home, '.elanous-hqstate'), bin = join(home, 'bin'), hours9 = new Date(Date.now() - 9 * 3_600_000);
    for (const dir of [real, bin]) mkdirSync(dir, { recursive: true });
    symlinkSync(real, join(home, '.elanous'));
    // This machine runs other scenes too. Only the git processes of this home count, and one without `lsof` is asked for its folder another way.
    const tool = (name: string): string => Bun.which(name) ?? '';
    writeFileSync(join(bin, 'ps'), `#!/bin/sh\n'${tool('ps')}' "$@" | grep -F -- '${home}/'\n`);
    writeFileSync(join(bin, 'lsof'), tool('lsof') ? `#!/bin/sh\nexec '${tool('lsof')}' "$@"\n` : `#!/bin/sh\nfor p in $(echo "$3" | tr , ' '); do printf 'p%s\\nn%s\\n' "$p" "$(readlink /proc/$p/cwd)"; done\n`);
    for (const name of ['ps', 'lsof']) chmodSync(join(bin, name), 0o755);
    const repo = (path: string): string => { const dir = join(home, path); Bun.spawnSync([tool('git'), 'init', '-q', dir]); return join(dir, '.git'); };
    const lock = (file: string, at?: Date): string => { writeFileSync(file, 'a lock'); if (at) utimesSync(file, at, at); return file; };
    const ours = repo('source/elanous-agent'), busy = repo('source/elanous'), customer = repo('customers/a-shop');
    const files = { oldAndUnused: lock(join(ours, 'index.lock'), hours9), young: lock(join(ours, 'config.lock')), ofLivingProcess: lock(join(busy, 'index.lock'), hours9), customers: lock(join(customer, 'index.lock'), hours9) };
    // The machine's own row, laid down as a file: a test may not write through the operating ledger's door.
    const host = shortHost();
    mkdirSync(join(real, 'resource-ledger'));
    writeFileSync(join(real, 'resource-ledger/events.jsonl'), `${JSON.stringify({ event: 'world-actor', at: new Date().toISOString(), by: 'loop:guardian', actor: { id: `host:${host}`, kind: 'host', mode: 'owner', registered: true, host, owner: 'RES', meta: { health: 'healthy', registryState: 'active', tags: ['cleanup:git-locks'] } } })}\n`);
    const probe = join(home, 'probe.ts'), from = (path: string) => JSON.stringify(join(REPO, path));
    writeFileSync(probe, `import { effectiveInstanceRoot } from ${from('src/instance/resolve.ts')};
import { reapHostGitLocks } from ${from('src/kit/reap/index.ts')};
const r = reapHostGitLocks(${JSON.stringify(host)}, effectiveInstanceRoot(), 'GUARDIAN', true);
console.log('RESULT ' + JSON.stringify({ removed: r.removed.map(x => [x.file, x.backupPath]), errors: r.errors }));
process.exit(0);`);
    const env: Record<string, string | undefined> = { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, ELANOUS_STATE_DIR: real };
    for (const key of ['ELANOUS_CONFIG_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'ELANOUS_HQ_UNIVERSE', 'ELANOUS_SEAT_STATE', 'RESOURCE_FACTS_LEDGER', 'ELANOUS_TEST_USER_HOME', 'ELANOUS_TEST_USER_HOME_PID']) delete env[key];
    const living = spawn(tool('git'), ['-C', join(home, 'source/elanous'), 'cat-file', '--batch'], { stdio: ['pipe', 'ignore', 'ignore'] });
    try {
      const run = Bun.spawnSync([process.execPath, probe], { cwd: home, env });
      const line = run.stdout.toString().split('\n').find(l => l.startsWith('RESULT '));
      if (!line) return { ok: false, diff: run.stderr.toString().slice(-800) };
      const said = JSON.parse(line.slice('RESULT '.length)) as { removed: [string, string][]; errors: unknown[] };
      const stays = Object.fromEntries(Object.entries(files).map(([name, file]) => [name, existsSync(file)]));
      const r = { stays, removed: said.removed.length, copyKept: said.removed.every(([, copy]) => existsSync(copy)), errors: said.errors };
      recorder.event('git-locks', r);
      return { ok: JSON.stringify(r) === JSON.stringify({ stays: { oldAndUnused: false, young: true, ofLivingProcess: true, customers: true }, removed: 1, copyKept: true, errors: [] }), diff: JSON.stringify(r) };
    } finally { living.stdin.end(); living.kill(); }
  },
}];
