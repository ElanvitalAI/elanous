// SERVER-LEARNS-THE-HQ-NUMBER — 12-25 06:38: the fleet asked every server for the HQ generation it had seen. A rented server cannot reach the
// arbiter, so none had one: nine servers were refused, each pick took 25 s, and one server took all work for 85 minutes.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { heldHqGeneration, hqFenceDecision, ownHqGeneration, type HqDeps } from '../../../hq/hq.js';
import { PROBES, ROLE_CHECKS } from '../../../kit/host-readiness/contract.js';
import { READINESS_CHECKS, readinessPolicyPath, readinessRowOf, type ReadinessRow } from '../../../kit/host-readiness/index.js';
import { sweepReadiness } from '../../../kit/host-readiness/live.js';
import { hostsFor } from '../../../kit/resource-facts/route.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { makeHost, roomy, sandboxSsh, scenePolicy, spotFact, sysbin, world, type Machine } from '../ops/host-readiness-sandbox.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HQ = 16;
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SERVER-LEARNS-THE-HQ-NUMBER',
  title: 'A new rented server learns the HQ generation from its readiness check and takes fleet work · a server that saw a higher one still refuses · a pick asks no server',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'hq-number-'));
    try {
      const text = readFileSync(readinessPolicyPath(), 'utf8'), bin = sysbin(root), tmp = join(root, 'tmp'); mkdirSync(tmp);
      const env = (x: Machine): NodeJS.ProcessEnv => ({ NODE_ENV: 'test', HOME: x.home, PATH: bin, LANG: 'C', TMPDIR: tmp });
      const names = ['new', 'old', 'newer', 'broken', 'gateonly'] as const;
      const m = Object.fromEntries(names.map(n => [n, makeHost(root, n, env)])) as Record<typeof names[number], Machine>;
      const file = (n: typeof names[number]) => join(m[n].home, '.elanous-hq', 'seen-generation');
      const put = (n: typeof names[number], text: string) => { mkdirSync(dirname(file(n)), { recursive: true }); writeFileSync(file(n), text); };
      const read = (n: typeof names[number]) => existsSync(file(n)) ? readFileSync(file(n), 'utf8') : null;
      put('old', '15\n'); put('newer', '17\n'); put('broken', 'not a number\n');

      const facts = names.map(n => spotFact(n, n === 'gateonly' ? { roles: ['gate', 'test'], tags: ['billing:spot', 'role:gate'] } : {}));
      const rows = new Map<string, ReadinessRow>(); let calls = 0;
      const ssh = sandboxSsh(m, env);
      const sweep = (generation: number | null) => sweepReadiness({ policy: scenePolicy(text, m.new), done: null, hosts: facts.map(f => ({ ...f, ...(rows.has(f.host) && { readiness: rows.get(f.host) }) })),
        role: { hqVersion: null, maxPatchLag: 0, hqGeneration: generation }, ssh: async (...a) => { calls += 1; return ssh(...a); }, now: () => new Date(),
        // through JSON and the reader, as the ledger does
        writeRows: rs => { for (const r of rs) rows.set(r.host, readinessRowOf(JSON.parse(JSON.stringify(r.row)))!); return rs.length; } });
      // Node, disk and the other checks of this machine are not what this scene measures (HOST-READINESS-GATE does): they count as passed.
      const asReady = (n: string): HostFact => { const row = rows.get(n)!; return { ...facts.find(f => f.host === n)!, readiness: { ...row, verdict: 'ready', failed: [], passed: [...new Set<string>([...READINESS_CHECKS, ...ROLE_CHECKS, ...Object.keys(PROBES)])] } }; };
      const pick = (own: number | null) => { const refused: string[] = [];
        const ok = hostsFor('ta-launch', { facts: world(['new', 'old', 'newer', 'broken'].map(asReady)), capacity: null, probe: roomy, hqOwn: () => own, onIneligible: r => refused.push(`${r.host}: ${r.why}`) });
        return { ok: [...ok].sort(), refused: refused.sort() }; };

      // 1. HQ cannot read its lease: nothing is written, and a server without a number is refused as before.
      await sweep(null);
      const blind = { files: names.map(read), pick: pick(HQ) };
      // 2. HQ holds the lease: the same check tells every work server; a higher number and a server without work are left alone.
      await sweep(HQ);
      const asked = calls; const told = { files: names.map(read), mode: statSync(file('new')).mode & 0o777, rows: names.map(n => rows.get(n)?.hqGeneration ?? null), pick: pick(HQ), asked: calls - asked };
      // 3. This HQ was replaced (it is 16, a newer one is 17): the server that met the newer one refuses, there and in the pick.
      const sec = Math.floor(Date.now() / 1000), hqDir = join(root, 'hq'); mkdirSync(hqDir, { recursive: true });
      const lease = (holder: string, generation: number, renewedAt = sec): string => `${JSON.stringify({ holder, generation, acquiredAt: 1, renewedAt, ttlSeconds: 1500 })}\n`;
      const as = (me: string, raw: string | null): HqDeps => ({ config: { hostName: me, arbiter: 'arbiter', standby: '', ttlSeconds: 1500 }, hostPath: join(hqDir, 'none'), localPath: join(hqDir, 'state', `${me}.json`),
        store: { read: () => { if (raw === null) throw new Error('arbiter unreachable'); return { now: sec, raw }; }, cas: () => false }, now: () => sec, log: () => undefined });
      const before = hqFenceDecision('cron', as('old-hq', lease('old-hq', HQ))).run;
      const replaced = as('old-hq', lease('new-hq', HQ + 1));
      const own = { live: ownHqGeneration(as('old-hq', lease('old-hq', HQ))), replaced: ownHqGeneration(replaced), ended: ownHqGeneration(as('old-hq', lease('old-hq', HQ, sec - 9000))),
        unread: ownHqGeneration(as('old-hq', null)), held: heldHqGeneration(replaced), other: heldHqGeneration(as('new-hq', null)) };
      const fence = { before, after: hqFenceDecision('cron', replaced).run };
      const measured = { blind, told, own, fence };
      ctx.recorder.event('hq.number', measured);
      const expected = {
        blind: { files: [null, '15\n', '17\n', 'not a number\n', null], pick: { ok: ['old'], refused: ['broken: HQ generation unknown or never seen', 'new: HQ generation unknown or never seen', 'newer: the host saw HQ generation 17, this HQ is 16'] } },
        told: { files: ['16\n', '16\n', '17\n', '16\n', null], mode: 0o600, rows: [16, 16, 17, 16, 0], pick: { ok: ['broken', 'new', 'old'], refused: ['newer: the host saw HQ generation 17, this HQ is 16'] }, asked: 0 },
        own: { live: HQ, replaced: null, ended: null, unread: null, held: HQ, other: null },
        fence: { before: true, after: false },
      };
      return JSON.stringify(measured) === JSON.stringify(expected) ? { ok: true } : simWorldFailure(JSON.stringify({ measured, expected }), 'a work server learns the number once, never a lower one, and a pick reads the row');
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
