import { createServer } from 'node:net';
import { createElsCore } from '../../../els/core.js';
import { createGitLabels } from '../../../els/git-label.js';
import { emptyJournal } from '../../../els/space.js';
import { serveConnection } from '../../../els/server.js';
// CORE-FINDINGS-ELS-REST-U1: observe the shipped socket entry with real Git and isolated panes.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { requestEls } from '../../../els/client.js';
import { elsSocketPath, startElsServer } from '../../../els/server.js';
import { simWorldScenarios as previous } from './git-label-storm.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-ELS-REST-U1',
  title: 'Git label storm through the shipped ELS entry',
  async run(ctx) {
    const mainResult = await mainScenarios[0]!.run(ctx);
    if (!mainResult.ok) return mainResult;
    const root = ctx.universeRoot;
    const repo = join(root, 'repo');
    const alias = mkdtempSync(join(tmpdir(), 'els-u1-'));
    const oldPath = process.env.PATH;
    let server: Awaited<ReturnType<typeof startElsServer>> | undefined;
    try {
    symlinkSync(root, join(alias, 'world'));
    const state = join(alias, 'world', 'state');
    const bin = join(root, 'bin');
    const log = join(root, 'git-calls');
    mkdirSync(repo, { recursive: true }); mkdirSync(bin, { recursive: true });
    const git = (...args: string[]) => execFileSync('/usr/bin/git', ['-C', repo, ...args], { encoding: 'utf8' });
    git('init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'tracked'), 'before\n');
    git('add', 'tracked'); git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'initial');
    const other = join(root, 'other');
    git('worktree', 'add', '-q', '-b', 'other', other);
    writeFileSync(log, '');
    writeFileSync(join(bin, 'git'), `#!/bin/sh\nprintf '%s\n' "$PWD" >> '${log}'\nexec /usr/bin/git "$@"\n`, { mode: 0o755 });
    process.env.PATH = `${bin}:${oldPath ?? ''}`;
      let id = 0;
      server = await startElsServer({ stateRoot: state, spawn: () => ({ id: `pty-${++id}`, isAlive: () => true, write: () => {}, renderScreen: async () => '', onExit: () => {}, kill: () => {} }) });
      if ('exitCode' in server) return simWorldFailure('server did not start', server.message);
      const ask = (request: Parameters<typeof requestEls>[1]) => requestEls(elsSocketPath(state), request);
      for (const cwd of [repo, other]) {
        const result = await ask({ op: 'new', ws: 'SIM', cwd, command: ['sh'] });
        if (result.exitCode !== 0) return simWorldFailure('pane creation failed', result.message);
      }
      const listing = async () => {
        const result = await ask({ op: 'ls' });
        if (result.exitCode !== 0) throw new Error(result.message);
        return JSON.parse(result.message) as { panes: Array<{ cwd: string; git?: { branch: string; dirty: boolean } }> };
      };
      const count = (cwd: string) => readFileSync(log, 'utf8').split('\n').filter(line => line === cwd).length;
      await listing();
      await wait(800);
      const first = await listing();
      if (first.panes.find(p => p.cwd === repo)?.git?.branch !== 'main' || first.panes.find(p => p.cwd === other)?.git?.branch !== 'other')
        return simWorldFailure('initial labels missing', JSON.stringify(first.panes));
      if (count(repo) !== 1 || count(other) !== 1) return simWorldFailure('initial Git reads', readFileSync(log, 'utf8'));
      // Synthetic unrelated writes to the other worktree's metadata must not invalidate this checkout.
      for (let i = 0; i < 5; i++) {
        writeFileSync(join(other, 'tracked'), `other ${i}\n`);
        writeFileSync(join(repo, 'tracked'), `busy ${i}\n`);
        await listing(); await wait(250);
      }
      if (count(repo) !== 1 || count(other) !== 1) return simWorldFailure('storm exceeded one read before the gap', readFileSync(log, 'utf8'));
      await wait(30_500);
      const last = await listing();
      if (last.panes.find(p => p.cwd === repo)?.git?.dirty !== true || last.panes.find(p => p.cwd === other)?.git?.dirty !== true)
        return simWorldFailure('last change not shown', JSON.stringify(last.panes));
      if (count(repo) !== 2 || count(other) !== 2) return simWorldFailure('refresh count after gap', readFileSync(log, 'utf8'));
      ctx.recorder.event('socket-storm', { busyReads: count(repo), otherReads: count(other) });
    } finally {
      if (server && !('exitCode' in server)) await server.close();
      if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath;
      rmSync(alias, { recursive: true, force: true });
    }
    const existing = await previous[0]!.run(ctx);
    if (!existing.ok) return existing;
    return { ok: true };
  },
}];
const mainWait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

const mainScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-ELS-REST-U1',
  title: 'Git label storm through the shipped listing entry',
  async run(ctx) {
    const busy = join(ctx.universeRoot, 'busy');
    const calm = join(ctx.universeRoot, 'calm');
    mkdirSync(busy, { recursive: true }); mkdirSync(calm, { recursive: true });
    let version = 0;
    const calls: string[] = [];
    const changes = new Map<string, () => void>();
    const labels = createGitLabels(async root => {
      calls.push(root);
      return { root, branch: root === busy ? `v${version}` : 'calm', ahead: 0, behind: 0, dirty: false };
    }, undefined, cwd => cwd, (root, changed) => { changes.set(root, changed); return () => {}; }, 250);
    let journal = emptyJournal();
    const core = createElsCore({ load: () => journal, save: next => { journal = next; }, gitLabels: labels,
      mailBadges: () => new Map(), spawn: () => ({ id: `pty-${Math.random()}`, isAlive: () => true, write: () => {}, renderScreen: async () => '', onExit: () => {}, kill: () => {} }) });
    core.start();
    for (const cwd of [busy, calm]) {
      const result = core.newPane({ ws: 'SIM', cwd, command: ['sh'] });
      if (result.exitCode !== 0) return simWorldFailure('pane creation failed', result.message);
    }
    const short = mkdtempSync(join(tmpdir(), 'els-sim-'));
    symlinkSync(ctx.universeRoot, join(short, 'u'));
    const path = join(short, 'u', 'els.sock');
    const guard = { classify: () => ({ kind: 'outsider', note: 'sim' }), authorize: () => ({ allow: true }), audit: () => {} } as never;
    const server = createServer(socket => serveConnection(Promise.resolve(core), socket, ctx.universeRoot, async () => undefined, { current: guard }));
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(path, resolve); });
    try {
      const list = async () => {
        const result = await requestEls(path, { op: 'ls' }, 5000, null);
        if (result.exitCode !== 0) throw new Error(result.message);
        return JSON.parse(result.message) as { panes: Array<{ cwd: string; git?: { branch: string } }> };
      };
      ctx.recorder.step('socket-listing-under-writes');
      await list(); await mainWait(50);
      const initial = (await list()).panes;
      if (initial.find(row => row.cwd === busy)?.git?.branch !== 'v0' || initial.find(row => row.cwd === calm)?.git?.branch !== 'calm')
        return simWorldFailure('initial labels missing', 'Expected v0 and calm through els ls before the storm.');
      for (let i = 1; i <= 8; i++) { version = i; changes.get(busy)?.(); await list(); await mainWait(10); }
      if (calls.filter(root => root === busy).length !== 1 || calls.filter(root => root === calm).length !== 1)
        return simWorldFailure('storm spawned extra probes', `Expected one probe per checkout during the gap; got ${calls.length}.`);
      await mainWait(300);
      const rows = (await list()).panes;
      if (calls.filter(root => root === busy).length !== 2 || rows.find(row => row.cwd === busy)?.git?.branch !== 'v8')
        return simWorldFailure('last change missing', 'Expected exactly two busy probes and v8 through els ls.');
      if (calls.filter(root => root === calm).length !== 1 || rows.find(row => row.cwd === calm)?.git?.branch !== 'calm')
        return simWorldFailure('unchanged checkout changed', 'Expected one calm probe and calm through els ls.');
      return { ok: true };
    } finally {
      labels.refresh([]);
      await new Promise<void>(resolve => server.close(() => resolve()));
      rmSync(short, { recursive: true, force: true });
    }
  },
}];
