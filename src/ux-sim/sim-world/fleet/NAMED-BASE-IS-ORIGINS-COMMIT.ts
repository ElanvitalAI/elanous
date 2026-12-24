// NAMED-BASE-IS-ORIGINS-COMMIT — a goal with the base `main` starts on GitHub's main, not on the branch of that name that a server once made.
// On 12-24 minim5's own `main` stood at 11-27: ELAN-ASK-RUN-40AA4869 looked for files of December, found none and answered «no change».
import assert from 'node:assert/strict';
import { execFileSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { liveBatchRemote } from '../../../worker/fleet-batch-remote.js';
import { spotBase } from '../../../worker/spot-source.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NAMED-BASE-IS-ORIGINS-COMMIT',
  title: 'A goal with a branch name as its base starts on the newest commit of GitHub, on our own server and on a spot',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo'); mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...args], { encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main'); git('commit', '-q', '--allow-empty', '-m', 'November'); const old = git('rev-parse', 'HEAD');
    const fresh = git('commit-tree', `${old}^{tree}`, '-p', old, '-m', 'December'); git('update-ref', 'refs/remotes/origin/main', fresh);
    git('branch', 'only-here');
    let sent: Array<{ base?: string }> = [], scripts: string[] = [];
    // The ssh program: keeps the script and the goal it was given, and answers with a finished run.
    const exec = (argv: readonly string[]): ChildProcessWithoutNullStreams => {
      const script = argv.at(-1)!, stdout = new PassThrough(), stderr = new PassThrough(), stdin = new PassThrough(); scripts.push(script);
      const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr, kill: () => true }) as unknown as ChildProcessWithoutNullStreams;
      const end = (text: string) => { let open = 2; for (const s of [stdout, stderr]) s.once('end', () => { if (--open === 0) child.emit('close', 0, null); }); stdout.end(text); stderr.end(); };
      if (/git fetch/.test(script)) setTimeout(() => end(''), 0);
      else stdin.once('data', (line: Buffer) => { sent = JSON.parse(line.toString().split('\n')[0]!) as typeof sent;
        end(JSON.stringify({ plan: { kind: 'child-harness' }, envelopes: [{ id: 'G', goal: 'g', lane: 'lane:G', workerId: 'w', state: 'done', summary: 'built', left: [] }] })); });
      return child;
    };
    const start = async (base?: string) => { sent = []; scripts = [];
      const r = await liveBatchRemote('https://example.invalid/fleet/repo.git', 60_000, { artifactRoot: join(ctx.universeRoot, 'artifacts'), exec }, { repo })
        .run('own-server', { id: 'G', goal: 'g', ...(base ? { base } : {}) }); assert.equal(r.state, 'finished'); return sent[0]!.base; };
    // C1 our own server gets the commit of GitHub's main, and brings it before the body starts
    assert.equal(await start('main'), fresh); assert.ok(scripts.some(s => s.includes(`git fetch`) && s.includes(fresh)));
    // C2 the same for a spot, which asks this one question
    assert.equal(spotBase(repo, 'main'), fresh); assert.equal(spotBase(repo), fresh);
    // E1 what is not a name stays: a commit, a parked branch, no base at all, and a branch that only this repository has
    assert.equal(await start(old), old); assert.equal(await start('park/G/0123456789ab'), 'park/G/0123456789ab'); assert.equal(await start(), undefined);
    assert.equal(spotBase(repo, 'only-here'), old); assert.equal(spotBase(repo, 'refs/heads/main'), old);
    ctx.recorder.event('base sent', { fresh });
    return { ok: true };
  },
}];
