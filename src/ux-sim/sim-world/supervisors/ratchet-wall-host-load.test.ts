import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { gate, simWorldScenarios } from './ratchet-wall-host-load.js';
import { existsSync, readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchRatchet, liveRemoteIo, loadLandChecksPolicy } from '../../../land-graph/land-checks-remote.js';

test('concurrent ratchet workers use separate hosts and follow the changed policy', async () => {
  const events: unknown[] = [];
  const result = await simWorldScenarios[0]!.run({
    universeRoot: tmpdir(), recorder: { event: (_: string, data: unknown) => events.push(data) },
  } as never);
  expect(result).toEqual({ ok: true });
  expect(events).toHaveLength(1);
}, 20_000);

for (const budget of [180, 10]) {
  test(`delayed SSH with a slow mirror clock spends the caller's ${budget}s budget (mirror 900s)`, () => {
    const home = mkdtempSync(join(tmpdir(), 'ratchet-budget-'));
    const path = process.env.PATH;
    try {
      gate(home);
      const policies = join(home, 'source/elanous-agent/graphs/policies');
      mkdirSync(policies, { recursive: true });
      writeFileSync(join(policies, 'land-checks-remote.yaml'), 'timeout_sec:\n  isolation: 900\n');
      const bin = join(home, '.bun/bin');
      writeFileSync(join(bin, 'date'), '#!/bin/bash\necho $(($( /bin/date +%s ) - 3600))\n', { mode: 0o755 });
      writeFileSync(join(bin, 'ssh'), `#!/bin/bash
        export HOME="$(cd "$(dirname "$0")/../.." && pwd)"
        sleep 1.2
        exec bash -c "\${!#}"
      `, { mode: 0o755 });
      process.env.PATH = bin + ':' + path;
      const policy = loadLandChecksPolicy();
      policy.timeoutSec.isolation = budget;
      const worker = join(import.meta.dir, '../../../../seat-state/OP/tools/enqueue-ratchet-remote.sh');
      const live = liveRemoteIo(policy, 'op-ratchet-preflight');
      let output = '';
      const rc = dispatchRatchet({ pr: '7', head: 'a'.repeat(40), main: 'b'.repeat(40), repo: home, worker, hosts: ['gate'] }, {
        createBundle: () => home, removeLocal() {}, now: Date.now, copy: () => true,
        probe: () => ({ status: 0, stdout: '134217728 134217728 0 0' }),
        ssh(host, args, script, timeout) {
          expect(timeout).toBe(budget * 1000);
          args[3] = join(home, 'bundle');
          const result = live.ssh(host, args, script, timeout);
          output = result.stdout;
          return result;
        },
      }, policy);
      const walls = join(home, 'walls');
      if (budget === 10) {
        expect(output).toMatch(/result=unmeasured reason=no-install-budget-left budget=[1-8]s/);
        expect(existsSync(walls)).toBe(false);
        expect(rc).toBe(2);
      } else {
        expect(rc).toBe(0);
        expect(Number(readFileSync(walls, 'utf8'))).toBeLessThanOrEqual(budget - 2 - 30);
      }
    } finally {
      process.env.PATH = path;
      rmSync(home, { recursive: true, force: true });
    }
  }, 15000);
}
