import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveBatchRemote } from '../../../worker/fleet-batch-remote.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FIXED-SERVER-GETS-THE-TIP',
  title: 'A fixed server receives a delayed commit, or the batch names it and tries the next server',
  async run(ctx) {
    const root = ctx.universeRoot, repo = join(root, 'origin'), bin = join(root, 'bin');
    mkdirSync(bin, { recursive: true });
    const realGit = Bun.which('git')!;
    const git = (...args: string[]) => execFileSync(realGit, ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd: root, encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main', repo);
    git('-C', repo, 'commit', '-qm', 'old', '--allow-empty');
    for (const host of ['first', 'next', 'first-absent', 'next-absent']) {
      mkdirSync(join(root, host), { recursive: true });
      git('clone', '-q', repo, join(root, host, 'fleet-repo'));
    }
    git('-C', repo, 'commit', '-qm', 'tip', '--allow-empty');
    const tip = git('-C', repo, 'rev-parse', 'HEAD');
    writeFileSync(join(bin, 'eln'), `#!${process.execPath}
const fs = require('node:fs');
const cp = require('node:child_process');
if (process.argv.slice(2).join(' ') !== 'fleet batch --goals-file - --json') process.exit(1);
cp.execFileSync(${JSON.stringify(realGit)}, ['cat-file', '-e', process.env.TIP]);
const goal = JSON.parse(fs.readFileSync(0, 'utf8'))[0];
fs.appendFileSync(process.env.DISPATCHES, process.env.HOST_NAME + '\\n');
console.log(JSON.stringify({envelopes:[{id:goal.id,goal:goal.goal,lane:'remote',workerId:'child',state:'done',summary:'started',left:[]}]}));
`, { mode: 0o755 });
    writeFileSync(join(bin, 'git'), `#!/bin/bash
if [ "$1" = fetch ] && [[ "$HOST_NAME" = first* ]]; then
  n=0; [ ! -f "$COUNT" ] || n=$(cat "$COUNT"); n=$((n+1)); echo "$n" > "$COUNT"
  if [ "$n" -le "$FAILS" ]; then echo 'secret-fetch-token' >&2; exit 1; fi
fi
exec '${realGit}' "$@"
`, { mode: 0o755 });
    async function scene(fails: number) {
      const count = join(root, `count-${fails}`), dispatches = join(root, `dispatches-${fails}`);
      const first = fails === 2 ? 'first' : 'first-absent';
      const next = fails === 2 ? 'next' : 'next-absent';
      assert.throws(() => git('-C', join(root, first, 'fleet-repo'), 'cat-file', '-e', tip));
      const remote = liveBatchRemote(repo, 30_000, { exec(argv) {
        const host = argv.at(-2)!, script = argv.at(-1)!;
        return spawn('bash', ['-c', script.replace(/^bash -lc /, 'bash -c ')], { env: { ...process.env, HOME: join(root, host), PATH: `${bin}:${process.env.PATH}`, HOST_NAME: host, COUNT: count, FAILS: String(fails), TIP: tip, DISPATCHES: dispatches, GIT_ALLOW_PROTOCOL: 'file', GIT_CONFIG_NOSYSTEM: '1' } });
      } }, { repo, implementBase: tip });
      const never = async (): Promise<never> => { throw Error('unexpected local launch'); };
      const result = await runFleetBatch({ goals: [{ id: 'G', goal: 'start goal', deliverable: 'report' }], kind: 'child-harness',
        bodyKinds: { deliverables: { report: true }, deliverableCompletion: {}, completions: [], codeCompletions: [] },
        host: { hostname: 'hq', cpus: 1, load1: 1, totalRamMb: 32768, freeRamMb: 0 }, hqHost: 'hq', hqIdentity: 'hq',
        fleet: { spawn: never, stop: never, collect: never }, policy: loadFleetBatchPolicy(),
        byHost: { [first]: { idle: 2, working: 0 }, [next]: { idle: 1, working: 0 } }, remote, spotHost: () => false });
      return { envelope: result.envelopes[0]!, count: Number(readFileSync(count, 'utf8')), dispatches: readFileSync(dispatches, 'utf8').trim().split('\n') };
    }
    const transient = await scene(2);
    assert.equal(transient.envelope.state, 'done', JSON.stringify(transient));
    assert.equal(transient.count, 3);
    assert.deepEqual(transient.dispatches, ['first']);
    const absent = await scene(100);
    assert.equal(absent.envelope.state, 'done', JSON.stringify(absent));
    assert.ok(absent.envelope.summary.includes('first') && absent.envelope.summary.includes(tip), absent.envelope.summary);
    assert.ok(!absent.envelope.summary.includes('secret-fetch-token'));
    assert.equal(absent.count, 3);
    assert.deepEqual(absent.dispatches, ['next-absent']);
    ctx.recorder.event('fixed-server-tip', { transient, absent });
    return { ok: true };
  },
}];