// What a server says about its sign-ins is asked before the ledger's turn, for all at once, and stands for minutes (12-29: 44 s of a turn of 67 s were these questions to one Mac).
import { afterAll, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bodiesAhead, hostBodyProbe, hostRouteReady, loadFleetConductorPolicy } from './graph-nodes.js';

const root = mkdtempSync(join(tmpdir(), 'sign-ins-')); afterAll(() => rmSync(root, { recursive: true, force: true }));
/** «ssh» that gives no answer, so no sign-in of a real body is written down. */
function silent(name: string) {
  const door = join(root, name), log = `${door}.log`, base = loadFleetConductorPolicy(); writeFileSync(log, ''); writeFileSync(door, `#!/bin/sh\necho asked >> '${log}'\nexit 1\n`); chmodSync(door, 0o755);
  return { policy: { ...base, placement: { ...base.placement, sshArgv: [door] } }, asked: () => readFileSync(log, 'utf8').split('asked').length - 1 };
}

test('silence stands for two minutes for every caller, and is asked again after them', () => {
  const w = silent('one'); let now = 1_000_000; const clock = () => now;
  for (let i = 0; i < 3; i++) expect(hostBodyProbe(w.policy, clock)('mac', 'grok')).toContain('did not answer');
  expect(w.asked()).toBe(1); now += 121_000; hostBodyProbe(w.policy, clock)('mac', 'grok'); expect(w.asked()).toBe(2);
  const route = { id: 'grok', provider: 'grok', model: 'm', accounts: [] } as never, first = hostRouteReady(w.policy, clock)('mac', route), before = w.asked();
  expect(hostRouteReady(w.policy, clock)('mac', route)).toBe(first as never); expect(w.asked()).toBe(before);
});
test('what was asked for all servers at once is not asked again in the turn', async () => {
  const w = silent('two'), at: number[] = []; let out = 0;
  const n = await bodiesAhead(w.policy, ['mac', 'desk'], async () => { at.push(++out); await Bun.sleep(5); out--; return { status: 1, stdout: '', stderr: '' }; });
  expect(n.asked).toBeGreaterThan(1); expect(n.silent).toEqual(['mac', 'desk']); expect(at.at(-1)).toBe(n.asked);   // all of them were out together
  expect(hostBodyProbe(w.policy)('desk', 'grok')).toContain('did not answer'); expect(w.asked()).toBe(0);
  expect(await bodiesAhead(w.policy, ['mac', 'desk'], async () => { throw new Error('asked twice'); })).toEqual({ asked: 0, silent: [] });
});
