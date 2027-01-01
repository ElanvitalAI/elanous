import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { finishSpotImplementation, finishSpotRepair } from '../../../worker/spot-repair.js';
import type { BatchEnvelope } from '../../../worker/fleet-batch.js';
import { liveLend } from '../../../kit/fleet-conductor/lend-chunk-live.js';
import { loadFleetConductorPolicy, type ConductorDeps } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'EVERY-SHIPMENT-CHECKS-ITS-TYPES', title: 'Every rented shipment checks its own commit',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'every-shipment-'));
    const oldSlots = process.env.ELANOUS_TSC_SLOTS, oldCache = process.env.ELANOUS_TSC_BASE_CACHE_DIR;
    process.env.ELANOUS_TSC_SLOTS = '0'; process.env.ELANOUS_TSC_BASE_CACHE_DIR = join(root, 'cache');
    try {
      const assert = (condition: unknown, message: string) => { if (!condition) throw Error(message); };
      for (const road of ['repair', 'implementation', 'chunk'] as const) {
        const dir = join(root, road), worker = join(dir, 'worker'), hq = join(dir, 'hq'), forge = join(dir, 'forge.git'), bin = join(dir, 'bin'), ssh = join(dir, 'ssh'), mode = join(dir, 'mode');
        mkdirSync(worker, { recursive: true }); mkdirSync(bin);
        const env = { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid' };
        const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
        git(worker, 'init', '-q', '-b', 'main'); git(worker, 'init', '-q', '--bare', '-b', 'main', forge);
        mkdirSync(join(worker, 'src')); writeFileSync(join(worker, '.gitignore'), 'scripts\nnode_modules\n');
        for (const name of ['scripts', 'node_modules']) symlinkSync(resolve(import.meta.dir, '../../../..', name), join(worker, name));
        for (const name of ['tsconfig', 'tsconfig.gate', 'tsconfig.pwa-env']) writeFileSync(join(worker, name + '.json'), JSON.stringify({ compilerOptions: { types: [], skipLibCheck: true }, include: ['src/**/*.ts'] }));
        const file = join(worker, 'src/piece.ts'); writeFileSync(file, 'export const n: number = 1;\n');
        git(worker, 'add', '.'); git(worker, 'commit', '-qm', 'base'); const base = git(worker, 'rev-parse', 'HEAD');
        git(worker, 'remote', 'add', 'origin', forge); git(worker, 'push', '-q', 'origin', 'main', 'HEAD:refs/heads/pr-branch'); git(dir, 'clone', '-q', forge, hq);
        git(worker, 'checkout', '-qb', 'capsule/test'); writeFileSync(file, 'export const n: number = "bad";\n'); git(worker, 'commit', '-qam', 'bad piece');
        const redHead = git(worker, 'rev-parse', 'HEAD');
        writeFileSync(mode, 'normal');
        writeFileSync(join(bin, 'bun'), `#!/bin/sh\ncase "$(cat '${mode}')" in\nunavailable) echo 'compiler unavailable' >&2; exit 127;;\nmove) '${process.execPath}' "$@"; r=$?; [ "$r" -ne 0 ] || git update-ref refs/heads/capsule/test ${base}; exit "$r";;\n*) exec '${process.execPath}' "$@";;\nesac\n`); chmodSync(join(bin, 'bun'), 0o755);
        writeFileSync(ssh, `#!/bin/sh\nwhile [ $# -gt 1 ]; do shift; done\nexport PATH='${bin}':$PATH\neval "$1"\n`); chmodSync(ssh, 0o755);
        const p = loadFleetConductorPolicy();
        const policy = { ...p, placement: { ...p.placement, remoteRepo: worker }, ship: { ...p.ship, cwd: hq, remote: 'origin', gitSsh: ssh, labels: [] } };
        let created = 0;
        const gh = ((args: string[]) => ({ ok: true, stdout: Buffer.from(args[1] === 'list' ? '[]' : (created++, 'https://example.invalid/pull/123')), stderr: Buffer.alloc(0) })) as never;
        const envelope = (head: string): BatchEnvelope => ({ id: 'test', goal: 'test', lane: 'test', workerId: null, left: [], state: 'done', summary: `CAPSULE_SHIP test branch=capsule/test head=${head}${road === 'repair' ? ` original=${base}` : ''}` });
        const target = { pr: 42, branch: 'pr-branch', head: base };
        const read = () => ({ state: 'OPEN', crossRepository: false, branch: target.branch, head: base });
        const lend = liveLend(() => ({ policy, dir: join(dir, 'state', 'fleet') }) as unknown as ConductorDeps, { shipPolicy: () => policy, shipGh: gh, landChunk: async () => ({ green: true, code: 'ok', why: 'simulated landing' }) });
        const ship = async (head: string): Promise<{ ok: boolean; detail: string }> => {
          if (road === 'chunk') { const r = await lend.shipChunk!({ batch: 'chunk-test', branch: 'capsule/test', head, goals: ['PIECE'], captain: 'captain', host: 'sim' }); return { ok: r.outcome === 'landed', detail: r.detail }; }
          const r = road === 'repair' ? finishSpotRepair(hq, 'sim', target, read, policy, envelope(head)) : finishSpotImplementation(hq, 'sim', 'test', policy, envelope(head), gh);
          return { ok: r.state === 'done', detail: r.summary };
        };
        const published = () => git(forge, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads').split('\n').filter(Boolean);
        const initial = published().join('\n');
        const red = await ship(redHead);
        assert(!red.ok && red.detail.includes('TS2322') && red.detail.includes('src/piece.ts'), `${road} bad types: ${JSON.stringify(red)}`);
        assert(published().join('\n') === initial && created === 0, `${road} published bad types`);
        writeFileSync(file, 'export const n: number = 2;\n'); git(worker, 'commit', '-qam', 'fixed'); const head = git(worker, 'rev-parse', 'HEAD');
        writeFileSync(mode, 'unavailable'); const unavailable = await ship(head);
        assert(!unavailable.ok && unavailable.detail.includes('compiler unavailable') && published().join('\n') === initial, `${road} unavailable: ${JSON.stringify(unavailable)}`);
        assert(git(worker, 'rev-parse', 'refs/heads/capsule/test') === head, `${road} lost stranded work`);
        writeFileSync(mode, 'move'); const moved = await ship(head);
        assert(!moved.ok && moved.detail.includes('changed during type check') && published().join('\n') === initial, `${road} moved: ${JSON.stringify(moved)}`);
        git(worker, 'update-ref', 'refs/heads/capsule/test', head); writeFileSync(mode, 'normal');
        const green = await ship(head); const refs = published();
        assert(green.ok && refs.some(line => line.endsWith(' ' + head)), `${road} good types: ${JSON.stringify({ green, refs, head })}`);
        if (road === 'repair') assert(git(forge, 'rev-parse', 'refs/heads/pr-branch') === head, 'repair did not publish checked head');
        else assert(created === 1, `${road} expected one PR, got ${created}`);
        ctx.recorder.event('shipment.checked', { road, redHead, head });
      }
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
    finally { if (oldSlots === undefined) delete process.env.ELANOUS_TSC_SLOTS; else process.env.ELANOUS_TSC_SLOTS = oldSlots; if (oldCache === undefined) delete process.env.ELANOUS_TSC_BASE_CACHE_DIR; else process.env.ELANOUS_TSC_BASE_CACHE_DIR = oldCache; rmSync(root, { recursive: true, force: true }); }
  },
}];
