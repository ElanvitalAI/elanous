import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveShipToHq, loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldScenarios as original } from './main-repair-that-turns-a-refusal-waits.js';
import type { SimWorldScenario } from '../types.js';

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@sim', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@sim' } }).trim();

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-MAIN-REPAIR-THAT-TURNS-A-REFUSAL-WAITS', title: 'Unreadable and reversed main repairs',
  async run(ctx) {
    await original[0]!.run(ctx);
    const cases = [
      { name: '55489', file: 'pod.test.ts', old: 'expect(pod).not.toContain(openRouterSecret);', next: 'expect(pod).toContain(openRouterSecret);', hold: true },
      { name: 'sensitive-deleted', file: 'secret.test.ts', old: 'expect(secret).not.toContain(key);', next: null, hold: true },
      { name: 'ordinary-deleted', file: 'cart.test.ts', old: 'expect(cart).not.toContain(apple);', next: null, hold: false },
      { name: 'ordinary', file: 'cart.test.ts', old: 'expect(cart).not.toContain(apple);', next: 'expect(cart).toContain(apple);', hold: false },
      { name: 'stricter', file: 'pod.test.ts', old: 'expect(pod).not.toContain(openRouterSecret);', next: 'expect(pod).not.toContain(openRouterSecret);\nexpect(pod).not.toContain(otherSecret);', hold: false },
    ];
    for (const c of cases) {
      const root = join(ctx.universeRoot, `promise-${c.name}`), origin = join(root, 'origin.git'), worker = join(root, 'worker'), hq = join(root, 'hq'), ssh = join(root, 'ssh');
      mkdirSync(origin, { recursive: true }); mkdirSync(worker, { recursive: true });
      git(origin, 'init', '-q', '--bare', '-b', 'main'); git(worker, 'init', '-q', '-b', 'main');
      writeFileSync(join(worker, c.file), c.old + '\n'); git(worker, 'add', '.'); git(worker, 'commit', '-qm', 'base');
      git(worker, 'remote', 'add', 'origin', origin); git(worker, 'push', '-q', 'origin', 'main'); git(root, 'clone', '-q', origin, hq);
      git(worker, 'checkout', '-qb', 'fleet/cell');
      if (c.next === null) git(worker, 'rm', '-q', c.file); else { writeFileSync(join(worker, c.file), c.next + '\n'); git(worker, 'add', '.'); }
      git(worker, 'commit', '-qm', 'repair');
      writeFileSync(ssh, `#!/bin/sh\nwhile [ $# -gt 1 ]; do shift; done\ncd '${root}' && eval "$1"\n`, { mode: 0o755 });
      const base = loadFleetConductorPolicy(), policy = { ...base, placement: { ...base.placement, remoteRepo: 'worker' }, ship: { ...base.ship, gitSsh: ssh, labels: [] } };
      const gh = ((args: string[]) => args[1] === 'create' ? { ok: true, stdout: Buffer.from('https://example.invalid/pull/1'), stderr: Buffer.from('') } : { ok: true, stdout: Buffer.from('[]'), stderr: Buffer.from('') }) as NonNullable<Parameters<typeof liveShipToHq>[3]>;
      const warnings: string[] = [], warn = console.warn;
      let result: ReturnType<typeof liveShipToHq>;
      try { console.warn = (...args: unknown[]) => warnings.push(args.map(String).join(' ')); result = liveShipToHq({ host: 'pad', branch: 'fleet/cell', goalId: 'FU-MAIN-123', title: 'Repair', body: 'Repair' }, policy, hq, gh); }
      finally { console.warn = warn; }
      assert.equal(result.ok, !c.hold, `${c.name}: expected ${c.hold ? 'hold' : 'ship'}, observed ${JSON.stringify(result)}`);
      if (!result.ok && c.name === '55489') { assert.ok(result.detail.includes(c.old)); assert.ok(result.detail.includes(c.next!)); }
      if (!result.ok && c.name === 'sensitive-deleted') assert.match(result.detail, /unreadable.*secret\.test\.ts/);
      if (c.name === 'ordinary-deleted') { assert.equal(warnings.length, 1); assert.match(warnings[0]!, /main-repair-diff-unreadable/); }
    }
    ctx.recorder.event('promise-kept-main-repair', { repairs: cases.length });
    return { ok: true };
  },
}];
