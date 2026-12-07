// kit/compute-grant — `eln grant …`. Sharer: create · share · list · usage · revoke · serve. Seat holder: redeem · me · run.
// 🔗 내부 문서 `COMPUTE-GRANT` §5
import type { Command } from 'commander';
import { writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { installId } from '../../error-report/report.js';
import { appendAuditSafe } from '../audit-ledger/index.js';
import { previewCode, readSeats, redeemCode, runOnSeat, seatBadge, seatsFile } from './client.js';
import { loadGrantPolicy, parseUsd, usd, type GrantPolicy } from './policy.js';
import { runpodAdapter } from './providers.js';
import { qrPng, qrText } from './qr.js';
import { makeGrantRelay } from './relay.js';
import { registerRunpodGpuCommands } from '../runpod-gpu/cli.js';
import { GrantStore } from './store.js';

export const grantDbPath = (root = effectiveInstanceRoot()) => join(root, 'compute-grant', 'grants.db');
export const grantAuditPath = (root = effectiveInstanceRoot()) => join(root, 'compute-grant', 'audit.jsonl');
const openStore = () => new GrantStore(grantDbPath());
const out = (s: string) => process.stdout.write(`${s}\n`);
const fail = (s: string): never => { process.stderr.write(`${s}\n`); process.exit(1); };

export function relayBase(policy: GrantPolicy, override?: string): string {
  const b = override ?? policy.relay.publicBase ?? `http://${policy.relay.bind}:${policy.relay.port}`;
  return b.replace(/\/+$/, '');
}

async function secretPresent(id: string): Promise<boolean> {
  const { getSecretAsync } = await import('../../nexus/config/secrets/index.js');
  return !!(await getSecretAsync(id));
}

export function registerGrantCommands(program: Command): void {
  const g = program.command('grant').description('Share your compute credit (e.g. a RunPod key) without handing anyone the key — COMPUTE-GRANT');

  registerRunpodGpuCommands(g);

  g.command('create')
    .description('Create a grant from a key you stored with `eln secret set` (the key never leaves this machine)')
    .requiredOption('--provider <id>', 'provider (runpod)')
    .requiredOption('--secret <id>', 'eln secret id of the key, e.g. RUNPOD_API_KEY')
    .requiredOption('--budget <usd>', 'hard stop for the whole grant, e.g. 30')
    .requiredOption('--per-member <usd>', 'most one seat may use, e.g. 1')
    .requiredOption('--expires <date>', 'end of the grant (YYYY-MM-DD = end of that day UTC, or ISO time)')
    .requiredOption('--allow <jobs>', 'comma list of jobs from graphs/policies/compute-grant.yaml, e.g. image-to-3d')
    .option('--label <text>', 'what people see as the giver, e.g. "Joosung\'s GPU credit"')
    .option('--runs-per-hour <n>', 'per seat')
    .action(async (o) => {
      const policy = loadGrantPolicy();
      const allow = String(o.allow).split(',').map((s: string) => s.trim()).filter(Boolean);
      for (const j of allow) { const spec = policy.jobs[j]; if (!spec) fail(`unknown job «${j}» — jobs: ${Object.keys(policy.jobs).join(', ')}`); else if (spec.provider !== o.provider) fail(`job «${j}» runs on ${spec.provider}, not ${o.provider}`); }
      if (!/^[A-Za-z0-9_.:/-]{1,128}$/.test(o.secret)) fail('bad secret id');
      if (!(await secretPresent(o.secret))) fail(`secret ${o.secret} is not stored — run: eln secret set ${o.secret}`);
      const expires = /^\d{4}-\d{2}-\d{2}$/.test(o.expires) ? `${o.expires}T23:59:59.000Z` : new Date(o.expires).toISOString();
      const store = openStore();
      const row = store.createGrant({ label: o.label ?? `${hostname().split('.')[0]}'s ${o.provider} credit`, provider: o.provider, secretRef: o.secret, budgetMicros: parseUsd(o.budget), perSeatMicros: parseUsd(o.perMember), expiresAt: expires, allow, runsPerHour: Number(o.runsPerHour ?? policy.defaults.runsPerSeatPerHour), concurrent: policy.defaults.concurrentPerSeat });
      store.close();
      out(`grant ${row.id} · ${row.label} · budget ${usd(row.budget_micros)} · per seat ${usd(row.per_seat_micros)} · until ${row.expires_at} · jobs ${allow.join(',')}`);
      out(`next: eln grant share ${row.id} --seats <n>`);
    });

  g.command('share <grant>')
    .description('Mint a code for N seats — prints the code, the link and a QR of the link')
    .requiredOption('--seats <n>', 'how many people may redeem this code')
    .option('--expires <date>', 'code ends earlier than the grant')
    .option('--base <url>', 'relay address people reach (default: compute-grant.yaml relay.public_base)')
    .option('--qr-png <path>', 'also write the QR as a PNG (for a lecture screen)')
    .action((grantId: string, o) => {
      const seats = Number(o.seats);
      if (!Number.isInteger(seats) || seats < 1 || seats > 1000) fail('--seats must be 1..1000');
      const store = openStore();
      const grant = store.grant(grantId) ?? fail(`no grant ${grantId}`);
      if (grant.status !== 'active') fail('grant is revoked');
      const expires = o.expires ? (/^\d{4}-\d{2}-\d{2}$/.test(o.expires) ? `${o.expires}T23:59:59.000Z` : new Date(o.expires).toISOString()) : null;
      const c = store.share(grantId, seats, expires);
      store.close();
      const link = `${relayBase(loadGrantPolicy(), o.base)}/g/${c.code}`;
      out(`code  ${c.code}   (${seats} seats${expires ? ` · until ${expires}` : ''})`);
      out(`link  ${link}`);
      out(`app   elanous://grant/${c.code}?relay=${encodeURIComponent(new URL(link).origin)}`);
      if (o.qrPng) { const p = resolve(o.qrPng); writeFileSync(p, qrPng(link)); out(`qr    ${p}`); }
      out(qrText(link));
    });

  g.command('list').description('Your grants').action(() => {
    const store = openStore();
    for (const r of store.grants()) out(`${r.id}  ${r.status.padEnd(7)}  ${usd(store.spent(r.id)).padStart(8)} / ${usd(r.budget_micros)}  seats ${store.seats(r.id).length}  until ${r.expires_at.slice(0, 10)}  ${r.label}`);
    store.close();
  });

  g.command('usage <grant>').description('Who used how much (per seat) · codes · what is left').option('--json').action((grantId: string, o) => {
    const store = openStore();
    const grant = store.grant(grantId) ?? fail(`no grant ${grantId}`);
    const runs = store.runs(grantId);
    const seats = store.seats(grantId).map((s) => ({ seat: s.id, name: s.name, redeemed: s.redeemed_at, revoked: !!s.revoked_at, runs: runs.filter((r) => r.seat_id === s.id).length, spent: usd(store.spent(grantId, s.id)) }));
    const codes = store.codes(grantId).map((c) => ({ code: c.code, seats: c.seats, used: store.seatsUsed(c.code), revoked: !!c.revoked_at, until: c.expires_at }));
    const view = { grant: grant.id, label: grant.label, status: grant.status, budget: usd(grant.budget_micros), spent: usd(store.spent(grantId)), held: usd(store.committed(grantId) - store.spent(grantId)), left: usd(Math.max(0, grant.budget_micros - store.committed(grantId))), runs: runs.length, seats, codes };
    store.close();
    if (o.json) { out(JSON.stringify(view, null, 2)); return; }
    out(`${view.grant} · ${view.label} · ${view.status} · spent ${view.spent} · held ${view.held} · left ${view.left} of ${view.budget} · runs ${view.runs}`);
    for (const c of codes) out(`  code ${c.code}  ${c.used}/${c.seats} seats${c.revoked ? ' · revoked' : ''}`);
    for (const s of seats) out(`  seat ${s.seat}  ${s.name.padEnd(16)} runs ${String(s.runs).padStart(3)}  spent ${s.spent}${s.revoked ? ' · revoked' : ''}`);
  });

  g.command('revoke <grant>').description('Stop a grant now (or one seat / one code) — the next call is refused')
    .option('--seat <seatId>').option('--code <code>')
    .action((grantId: string, o) => {
      const store = openStore();
      const done = o.seat ? store.revokeSeat(grantId, o.seat) : o.code ? store.revokeCode(grantId, String(o.code).toUpperCase()) : store.revokeGrant(grantId);
      store.close();
      out(done ? `revoked ${o.seat ? `seat ${o.seat}` : o.code ? `code ${o.code}` : `grant ${grantId}`}` : 'nothing to revoke (unknown or already revoked)');
    });

  g.command('resume <grant>').description('Resume a paused grant (paused when a run could not confirm its GPU stopped — check RunPod first)')
    .action((grantId: string) => {
      const store = openStore();
      const done = store.resumeGrant(grantId);
      store.close();
      out(done ? `resumed grant ${grantId}` : 'nothing to resume (unknown, active or revoked)');
    });

  g.command('serve').description('Run the relay on this machine (holds the key · runs jobs for seat holders)')
    .option('--bind <addr>').option('--port <n>')
    .action(async (o) => {
      const policy = loadGrantPolicy();
      const store = openStore();
      const swept = store.sweepStaleHolds(Math.max(...Object.values(policy.jobs).map((j) => j.maxSeconds), 60) * 1000 + 120_000);
      const { getSecretAsync } = await import('../../nexus/config/secrets/index.js');
      const relay = makeGrantRelay({
        store, policy: () => policy, adapters: { runpod: runpodAdapter() },
        keyFor: async (grant) => (await getSecretAsync(grant.secret_ref)) ?? null,
        // set below from the socket (any client-sent value is overwritten) · behind a proxy all callers share one address
        peer: (req) => req.headers.get('x-eln-peer') || null,
        record: (row) => appendAuditSafe(grantAuditPath(), 'compute-grant.audit.v1', row as unknown as Record<string, unknown>, { mode: 0o600 }),
      });
      const server = Bun.serve({
        hostname: o.bind ?? policy.relay.bind, port: Number(o.port ?? policy.relay.port), idleTimeout: 255,
        fetch: (req, srv) => relay.handle(new Request(req, { headers: (() => { const h = new Headers(req.headers); h.set('x-eln-peer', srv.requestIP(req)?.address ?? ''); return h; })() })),
      });
      out(`compute-grant relay on http://${server.hostname}:${server.port}${swept ? ` · closed ${swept} stale hold(s)` : ''}`);
    });

  // — seat holder —
  const seatsPath = () => seatsFile(effectiveInstanceRoot());
  g.command('redeem <codeOrLink>').description('Accept a shared credit on this device (shows what you get first)')
    .option('--relay <url>', 'relay address when you only have the code').option('--name <name>', 'how the sharer sees you').option('--yes', 'accept without asking')
    .action(async (input: string, o) => {
      const p = await previewCode(input, { relay: o.relay });
      if (!p.ok) fail(p.message);
      const ok = p as Extract<typeof p, { ok: true }>;
      out(`Use ${ok.offer.from} for ${ok.offer.jobs.join(', ')} · up to ${ok.offer.perSeat} · until ${ok.offer.until.slice(0, 10)}`);
      if (!o.yes) {
        process.stdout.write('Accept? [y/N] ');
        const line = await new Promise<string>((r) => process.stdin.once('data', (d) => r(String(d))));
        if (!/^y/i.test(line.trim())) { out('not accepted'); process.exit(0); }
      }
      const r = await redeemCode(input, { relay: o.relay ?? ok.relay, install: installId(effectiveInstanceRoot()), name: o.name ?? hostname().split('.')[0]!, seatsPath: seatsPath() });
      if (!r.ok) fail(r.message);
      const done = r as Extract<typeof r, { ok: true }>;
      out(`Accepted — Credit by ${done.badge.from} · ${done.badge.left} left · until ${done.badge.until.slice(0, 10)}`);
      process.exit(0);
    });

  g.command('me').description('Your seats on shared credits (badge)').action(async () => {
    for (const s of readSeats(seatsPath())) {
      const b = await seatBadge(s).catch((e) => ({ ok: false as const, code: 'unreachable', message: String((e as Error).message) }));
      out(b.ok ? `Credit by ${b.badge.from} · ${b.badge.left} left · until ${String(b.badge.until).slice(0, 10)} · ${b.badge.jobs.join(',')}` : `${s.from}: ${b.message || b.code}`);
    }
  });

  g.command('run <job>').description('Run one job on a shared credit (e.g. gpu-probe)').action(async (job: string) => {
    const seat = readSeats(seatsPath()).find((s) => s.jobs.includes(job));
    if (!seat) fail(`no seat allows ${job} — redeem a code first`);
    const r = await runOnSeat(seat!, job, undefined);
    if (!r.ok) fail(`${r.message || r.code}${r.left ? ` · ${r.left} left` : ''}`);
    out(`ok · ${JSON.stringify((r as { output?: unknown }).output)} · cost ${(r as { cost?: string }).cost} · ${(r as { left?: string }).left} left`);
  });
}
