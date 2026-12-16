import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { grantSeats, seatCreditBadge } from '../../../../apps/desktop/src/credit-redeem/grant-screen.js';
import { readSeats, redeemCode, runOnSeat, seatBadge, seatsFile } from '../../../kit/compute-grant/client.js';
import { releaseClassSeat } from '../../../kit/compute-grant/cli.js';
import { applyClassLlm, codexClassStatePath, codexConfigPath, codexEnvPath, undoClassLlm } from '../../../kit/compute-grant/codex-setup.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASS-CODE-LOCAL-CLEANUP',
  title: 'Release a class bundle and remove withdrawn Codex credentials',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, ok: boolean) => {
      ctx.recorder.event('desktop.check', { name, ok });
      if (!ok) failures.push(name);
    };
    const home = mkdtempSync(join(tmpdir(), 'class-cleanup-'));
    try {
      const codex = { home, platform: process.platform };
      const seatsPath = seatsFile(home);
      const env = codexEnvPath(home);
      const cfg = codexConfigPath(home);
      const state = codexClassStatePath(home);
      const backup = cfg + '.eln-class-backup';
      const read = (path: string) => readFileSync(path, 'utf8');
      const original = ctx.seed % 2 ? '# user\r\nKEEP=yes' : '# user\nKEEP=yes\n';
      const config = '# original\r\n';
      mkdirSync(join(home, '.codex'));
      writeFileSync(env, original);
      writeFileSync(cfg, config);
      const until = '2099-01-01T00:00:00Z';
      const relay = 'fixture:relay';
      const llm = { provider: 'fixture', providerId: 'fixture', profile: 'class', envKey: 'CLASS_TEST', key: randomUUID(),
        model: 'fixture', apiBase: relay, wireApi: 'responses' };
      const members = ['llm-key', 'text-to-3d', 'image-to-3d'].map(job => ({
        grant: job, seat: randomUUID(), token: randomUUID(), badge: { from: 'Class', jobs: [job], until, left: '$1' },
        benefit: { kind: job === 'llm-key' ? 'provider-credential' : 'credits', name: job, until },
      }));
      const released = new Set<string>();
      let revoked = false;
      const request = async (url: string, init?: RequestInit) => {
        if (url.endsWith('/redeem')) return Response.json({ ...members[0], llm, seats: members });
        const member = members.find(m => new Headers(init?.headers).get('authorization') === 'Bearer ' + m.token);
        if (!member || url.endsWith('/run')) return new Response(null, { status: 401 });
        if (url.endsWith('/release')) {
          released.add(member.grant);
          return Response.json({ released: true });
        }
        return Response.json({ badge: { ...member.badge, revoked } });
      };
      const redeem = () => redeemCode('ELN-ABCD-EFGH', { seatsPath, install: String(ctx.seed), name: 'fixture', relay,
        fetch: request, onLlm: (setup, context) => applyClassLlm(setup, codex, context.grant) });
      check('bundle setup failed', (await redeem()).ok && readSeats(seatsPath).length === members.length);
      check('release failed', (await releaseClassSeat({ seatsPath, codexDeps: codex, fetch: request })).ok);
      check('release left Meshy seat', !readSeats(seatsPath).some(s => s.jobs.includes('text-to-3d')));
      check('release left desktop badges', grantSeats(home).length === 0);
      check('relay did not receive every seat', released.size === members.length);
      check('second setup failed', (await redeem()).ok && read(env).includes(llm.key));
      const seat = readSeats(seatsPath).find(s => s.llm)!;
      const before = [cfg, state, backup].map(read);
      revoked = true;
      const me = await seatBadge(seat, request, undefined, codex);
      check('withdrawal missing', me.ok && me.badge.ended === 'withdrawn');
      check('withdrawal left managed key line', read(env) === original);
      check('restore files changed', [cfg, state, backup].every((p, i) => read(p) === before[i]));
      await undoClassLlm(llm.envKey, codex, seat.grant);
      check('undo lost original bytes', read(cfg) === config && read(env) === original);
      revoked = false;
      check('401 setup failed', (await redeem()).ok && read(env).includes(llm.key));
      const activeEnv = read(env);
      const denied = await runOnSeat(seat, seat.jobs[0]!, undefined, request, codex);
      check('bare 401 changed managed key', denied.status === 401 && read(env) === activeEnv);
      const withdrawn = await runOnSeat(seat, seat.jobs[0]!, undefined, async () =>
        Response.json({ error: { code: 'seat-revoked' } }, { status: 401 }), codex);
      check('seat-revoked left managed key', withdrawn.code === 'seat-revoked' && read(env) === original);
      check('desktop setup failed', (await redeem()).ok && read(env).includes(llm.key));
      revoked = true;
      const own = llm.envKey + '=' + randomUUID() + '\r\n';
      writeFileSync(env, read(env) + own);
      await seatCreditBadge(seat, request, codex);
      const edited = original + (original.endsWith('\n') ? '' : '\n') + own;
      check('desktop cleanup lost edits or kept key', read(env) === edited);
      await undoClassLlm(llm.envKey, codex, seat.grant);
      check('undo lost user edits', read(env) === edited && read(cfg) === config);
      writeFileSync(env, original);
      check('marker setup failed', (await redeem()).ok && read(env).includes(llm.key));
      const managed = read(env);
      const endLine = managed.trimEnd().split('\n').at(-1)! + '\n';
      const savedState = read(state);
      const broken = managed.slice(0, -endLine.length);
      writeFileSync(env, broken);
      const incomplete = await undoClassLlm(llm.envKey, codex, seat.grant);
      check('missing END reported success', !incomplete.envCleared && incomplete.code === 'env-cleanup-failed');
      check('missing END lost restore state', existsSync(state) && read(state) === savedState);
      check('missing END changed env', read(env) === broken);
      writeFileSync(env, endLine + managed);
      const retried = await undoClassLlm(llm.envKey, codex, seat.grant);
      check('early END blocked cleanup', retried.envCleared && read(env) === endLine + original + (original.endsWith('\n') ? '' : '\n'));
      return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
    } finally { rmSync(home, { recursive: true, force: true }); }
  },
}];
