import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { appliedBenefits } from '../../../../apps/desktop/src/credit-redeem/code-benefits.js';
import { grantSeats, seatCreditBadge } from '../../../../apps/desktop/src/credit-redeem/grant-screen.js';
import { readSeats, seatsFile, type SeatEntry } from '../../../kit/compute-grant/client.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export async function checkMixedSeats(root: string, seed: number, check: (name: string, ok: boolean) => void) {
  const badge = { from: 'Workshop', left: '$0.58', until: '2099-01-01T00:00:00Z', jobs: ['gpu-probe'] };
  const token = crypto.randomUUID();
  let released = false;
  const originalFetch = globalThis.fetch;
  const relay = 'http://relay.invalid';
  globalThis.fetch = Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    if (new URL(request.url).origin !== relay || request.headers.get('authorization') !== `Bearer ${token}`) return Response.error();
    const path = new URL(request.url).pathname;
    if (path === '/v1/grant/me' && request.method === 'GET') return Response.json({ badge });
    if (path === '/v1/grant/release' && request.method === 'POST') {
      released = true;
      return Response.json({ ok: true });
    }
    return Response.error();
  }, { preconnect: originalFetch.preconnect }) as typeof fetch;
  try {
    const seat: SeatEntry = { relay: relay, grant: `grant-${seed}`, seat: `seat-${seed}`, token,
      from: badge.from, jobs: badge.jobs, until: badge.until, redeemedAt: '2026-01-01T00:00:00Z' };
    const path = seatsFile(root);
    mkdirSync(dirname(path), { recursive: true });
    const bad = [null, 'broken', { grant: seat.grant }, { jobs: [] }, { grant: seed, jobs: [] }, { grant: 'bad', jobs: 'job' }];
    const bytes = Buffer.from(JSON.stringify({ seats: [...bad, seat] }));
    writeFileSync(path, bytes, { mode: 0o600 });
    const cli = async (...args: string[]) => {
      const result = await simCli(['--config-dir', root, 'grant', ...args], {
        allowPaths: [['grant', 'me'], ['grant', 'release']], stateRoot: root, configRoot: root, env: { HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: root },
      });
      const output = result.stdout + result.stderr;
      check(`${args[0]} no TypeError`, !output.includes('TypeError'));
      check(`${args[0]} no token`, !output.includes(token));
      check(`${args[0]} exit`, result.exitCode === 0);
      return result.stdout;
    };
    const seats = readSeats(path);
    check('only valid seat', seats.length === 1 && seats[0]?.seat === `seat-${seed}`);
    const me = await cli('me');
    check('grant me badge', me.includes('Credit by Workshop · $0.58 left'));
    try {
      const benefits = appliedBenefits(root);
      check('desktop benefit', benefits.length === 1 && benefits[0]?.grant === `grant-${seed}` && benefits[0].active);
      const rows = await Promise.all(grantSeats(root).map(s => seatCreditBadge(s)));
      check('desktop badge', rows.length === 1 && rows[0]?.from === 'Workshop' && rows[0].left === '$0.58');
    } catch (error) {
      check(error instanceof TypeError ? 'desktop TypeError' : 'desktop error', false);
    }
    check('read preserves bytes', readFileSync(path).equals(bytes));
    await cli('release', seat.grant);
    check('valid seat returned', released && JSON.parse(readFileSync(path, 'utf8')).seats.length === 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SEATS-READ-SANITIZE',
  title: 'Read mixed seats through grant me and desktop badges, then release',
  async run(ctx) {
    const failures: string[] = [];
    await checkMixedSeats(ctx.universeRoot, ctx.seed, (name, ok) => {
      ctx.recorder.event('desktop.check', { name, ok });
      if (!ok) failures.push(name);
    });
    return failures.length ? { ok: false, diff: failures.join(', ') } : { ok: true };
  },
}];
