// kit/compute-grant — `eln grant …`. Sharer: create · share · list · usage · revoke · serve. Seat holder: redeem · me · run.
// 🔗 내부 문서 `COMPUTE-GRANT` §5
import type { Command } from 'commander';
import { writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { installId } from '../../error-report/report.js';
import { appendAuditSafe } from '../audit-ledger/index.js';
import { previewCode, readSeats, redeemCode, releaseSeat, runOnSeat, seatBadge, seatsFile, type SeatEntry } from './client.js';
import { endOfDay, loadGrantPolicy, localTime, parseMoney, parseUsd, usd, usdKrw, type GrantPolicy } from './policy.js';
import { applyClassLlm, undoClassLlm, type CodexSetupDeps } from './codex-setup.js';
import { mintSheet, writeSecretFile, openRouterKeysClient, syncGrantKeys, withdrawKeys, type LlmKeysClient } from './llm-keys.js';
import type { GrantRow } from './store.js';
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

/** The provisioning client for a key-issuing grant — the management key is read from `eln secret` here and used only inside it. */
export async function llmKeysClientFor(policy: GrantPolicy, grant: GrantRow): Promise<LlmKeysClient | null> {
  const spec = policy.llmKeys[grant.provider];
  if (!spec) return null;
  const { getSecretAsync } = await import('../../nexus/config/secrets/index.js');
  const mgmt = await getSecretAsync(grant.secret_ref);
  return mgmt ? openRouterKeysClient(mgmt, { apiBase: spec.apiBase, workspace: grant.workspace ?? spec.workspace }) : null;
}

/** Where the class setup writes on this device (~/.codex). */
export const localCodexDeps = (): CodexSetupDeps => ({ home: homedir(), platform: process.platform, env: process.env });

export interface ReleaseClassSeatDeps {
  seatsPath: string;
  codexDeps: CodexSetupDeps;
  grant?: string;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  out?: (s: string) => void;
}

/** CLI `eln grant release [grant]` core: restore Codex when owned by this grant, hand the seat back, and leave foreign-owned Codex setups untouched. */
export async function releaseClassSeat(deps: ReleaseClassSeatDeps): Promise<{ ok: true; seat: SeatEntry; notOwner?: boolean } | { ok: false; message: string }> {
  const seats = readSeats(deps.seatsPath);
  const seat = deps.grant
    ? seats.find((x) => x.grant === deps.grant || x.seat === deps.grant)
    : (seats.find((x) => x.llm) ?? seats.find((x) => x.benefit && x.benefit.kind !== 'credits'));
  if (!seat) return { ok: false, message: 'No class credit on this device.' };
  // device first: the seat (and its record) is given back only once Codex is restored (Terra #44400 ⓒ)
  const u = seat.llm
    ? await undoClassLlm(seat.llm.envKey, deps.codexDeps, seat.grant)
    : { configChanged: false, envCleared: true };
  if (!u.envCleared) return { ok: false, message: `Codex could not be restored — the seat is kept; try again (${seat.llm!.envKey})` };
  const r = await releaseSeat(seat, deps.seatsPath, deps.fetch);
  if (!r.ok) return { ok: false, message: r.message };
  if (u.notOwner) {
    deps.out?.('seat given back · Codex is set up by another code now — left as it is');
    return { ok: true, seat, notOwner: true };
  }
  const msg = seat.llm
    ? `seat given back · Codex config ${u.configChanged ? 'restored' : 'unchanged'} · ${seat.llm.envKey} ${u.envCleared ? 'removed' : 'could not be removed'}`
    : `seat given back · ${seat.from}`;
  deps.out?.(msg);
  return { ok: true, seat };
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
    .requiredOption('--provider <id>', 'provider (runpod · openrouter = one official key per seat)')
    .option('--secret <id>', 'eln secret id of the key, e.g. RUNPOD_API_KEY (openrouter: the management key · default from policy)', '-')
    .requiredOption('--budget <amount>', 'hard stop for the whole grant, e.g. 30 or 100000krw')
    .requiredOption('--per-member <amount>', 'most one seat may use, e.g. 1 or 3000krw')
    .requiredOption('--expires <date>', 'end of the grant (YYYY-MM-DD = end of that day — UTC, or the policy zone for key grants — or ISO time)')
    .option('--allow <jobs>', 'comma list of jobs from graphs/policies/compute-grant.yaml, e.g. image-to-3d (not for key grants)')
    .option('--label <text>', 'what people see as the giver, e.g. "Joosung\'s GPU credit"')
    .option('--runs-per-hour <n>', 'per seat')
    .action(async (o) => {
      const policy = loadGrantPolicy();
      const spec = policy.llmKeys[o.provider];
      if (spec) {
        // class code v1 — one official key per seat (budget/per-member may be in won: «100000krw» · «₩3000»)
        const secret = o.secret === '-' ? spec.managementSecret : o.secret;
        if (!/^[A-Za-z0-9_.:/-]{1,128}$/.test(secret)) fail('bad secret id');
        if (!(await secretPresent(secret))) fail(`secret ${secret} is not stored — run: eln secret set ${secret} (the provider's management key)`);
        const budget = parseMoney(o.budget, policy.display.krwPerUsd);
        const per = Math.min(parseMoney(o.perMember, policy.display.krwPerUsd), spec.maxPerSeatMicros);
        const store = openStore();
        const row = store.createGrant({ label: o.label ?? `${hostname().split('.')[0]}'s class credit`, provider: o.provider, secretRef: secret, budgetMicros: budget, perSeatMicros: per, expiresAt: endOfDay(o.expires, policy.display.expiryUtcOffsetMinutes), allow: ['llm-key'], runsPerHour: 0, concurrent: 0 });
        store.close();
        out(`grant ${row.id} · ${row.label} · ${o.provider} keys · budget ${usdKrw(row.budget_micros, policy.display.krwPerUsd)} · per seat ${usdKrw(row.per_seat_micros, policy.display.krwPerUsd)} · keys end ${row.expires_at} · up to ${Math.floor(row.budget_micros / Math.max(1, row.per_seat_micros))} seats`);
        out(`next: eln grant share ${row.id} --seats <n>   (or a printed sheet: eln grant sheet ${row.id} --count <n> --out <file.csv>)`);
        return;
      }
      if (!o.allow) fail('--allow is required for this provider');
      const allow = String(o.allow).split(',').map((s: string) => s.trim()).filter(Boolean);
      for (const j of allow) { const spec = policy.jobs[j]; if (!spec) fail(`unknown job «${j}» — jobs: ${Object.keys(policy.jobs).join(', ')}`); else if (spec.provider !== o.provider) fail(`job «${j}» runs on ${spec.provider}, not ${o.provider}`); }
      if (o.secret === '-') fail('--secret is required for this provider');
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

  g.command('keys <grant>').description('Key grants dashboard: per-seat used · left · totals (pulled from the provider) · expired/withdrawn keys switched off')
    .option('--json')
    .action(async (grantId: string, o) => {
      const policy = loadGrantPolicy();
      const store = openStore();
      const grant = store.grant(grantId) ?? fail(`no grant ${grantId}`);
      const client = await llmKeysClientFor(policy, grant);
      if (!client) fail(`not a key grant, or management key ${grant.secret_ref} is not stored`);
      const sync = await syncGrantKeys(store, client!, grantId);
      const seats = new Map(store.seats(grantId).map((x) => [x.id, x.name]));
      const krw = policy.display.krwPerUsd;
      const all = store.keys(grantId);
      const usedOf = (k: (typeof all)[number]) => (k.disabled_at ? (k.final_usage_micros ?? k.limit_micros) : k.usage_micros);
      const rows = all.map((k) => ({ seat: k.seat_id, name: seats.get(k.seat_id) ?? '', key: k.name, used: usd(usedOf(k)), left: usd(k.disabled_at ? 0 : Math.max(0, k.limit_micros - k.usage_micros)), limit: usd(k.limit_micros), state: k.disabled_at ? 'off' : k.waiting_until ? 'waiting' : 'live' }));
      const totalUsed = all.reduce((a, k) => a + usedOf(k), 0);
      const view = { grant: grantId, ...sync, used: usdKrw(totalUsed, krw), committed: usdKrw(store.committed(grantId), krw), budget: usdKrw(grant.budget_micros, krw), keys: rows };
      store.close();
      if (o.json) { out(JSON.stringify(view, null, 2)); return; }
      out(`${grantId} · ${grant.label} · keys live ${sync.live} · switched off now ${sync.disabled}${sync.unresolved ? ` · ${sync.unresolved} could not be switched off` : ''}`);
      out(`  used ${view.used} · committed ${view.committed} of ${view.budget}`);
      for (const r of rows) out(`  ${r.name.padEnd(16)} ${r.key.padEnd(10)} used ${r.used.padStart(8)} · left ${r.left.padStart(8)} / ${r.limit} · ${r.state}`);
    });

  const writeSheetFiles = (r: { csv: string; html: string }, csvPath?: string, htmlPath?: string): string[] => {
    const wrote: string[] = [];
    for (const [path, text] of [[csvPath, r.csv], [htmlPath, r.html]] as const) {
      if (!path) continue;
      const p = resolve(path);
      writeSecretFile(p, text);
      wrote.push(p);
    }
    return wrote;
  };

  g.command('sheet <grant>').description('Key grants without the app: mint N keys → a CSV and/or a printable page with one QR per key (files 0600)')
    .requiredOption('--count <n>').option('--out <file.csv>').option('--html <file.html>').option('--prefix <name>', 'seat names', 'sheet')
    .action(async (grantId: string, o) => {
      const policy = loadGrantPolicy();
      const n = Number(o.count);
      if (!Number.isInteger(n) || n < 1 || n > 500) fail('--count must be 1..500');
      if (!o.out && !o.html) fail('give --out <file.csv> and/or --html <file.html>');
      const store = openStore();
      const grant = store.grant(grantId) ?? fail(`no grant ${grantId}`);
      const spec = policy.llmKeys[grant.provider];
      const client = await llmKeysClientFor(policy, grant);
      if (!spec || !client) fail(`not a key grant, or management key ${grant.secret_ref} is not stored`);
      const r = await mintSheet(store, client!, spec!, grant, n, o.prefix, (t) => qrPng(t, 4));
      store.close();
      const wrote = writeSheetFiles(r, o.out, o.html);
      out(`${r.made} key(s) → ${wrote.join(' · ')} (0600 · the files hold the keys: hand them out, then delete them · withdraw all: eln grant revoke ${grantId})${r.stopped ? ` · stopped: ${r.stopped}` : ''}`);
    });

  g.command('class').description('A class in one line (OpenRouter keys): grant ⊕ redeem code for N seats ⊕ optional printed key sheet')
    .option('--provider <id>', 'key provider from compute-grant.yaml llm_keys', 'openrouter')
    .requiredOption('--seats <n>', 'people who redeem the code in the Elanous desktop')
    .requiredOption('--per-seat-limit <amount>', 'hard limit of each key, e.g. 2 or 2800krw')
    .requiredOption('--valid-until <time>', 'keys end — YYYY-MM-DD = 23:59:59 that day (KST) · or 2027-01-04T18:00 (KST)')
    .option('--valid-from <time>', 'keys open — 2027-01-04T09:00 (KST) · no key works before')
    .option('--budget <amount>', 'whole-class stop (default: seats × limit) — keep the provider workspace cap at or under it')
    .option('--key-prefix <name>', 'key names <prefix>-001 …', 'class')
    .option('--workspace <slug>', 'provider workspace the keys are made in (its budget cap = fence 2) — default from policy')
    .option('--label <text>', 'what students see as the giver')
    .option('--secret <id>', 'eln secret id of the workspace management key (default from policy)')
    .option('--sheet-count <n>', 'also mint N keys on a printed sheet (no app)', '0')
    .option('--sheet <file.csv>').option('--sheet-html <file.html>')
    .option('--base <url>', 'relay address people reach').option('--qr-png <path>', 'QR of the redeem link (lecture screen)')
    .action(async (o) => {
      const policy = loadGrantPolicy();
      const spec = policy.llmKeys[o.provider] ?? fail(`no key provider «${o.provider}» in compute-grant.yaml llm_keys`);
      const seats = Number(o.seats);
      const sheetCount = Number(o.sheetCount);
      if (!Number.isInteger(seats) || seats < 0 || seats > 1000) fail('--seats must be 0..1000');
      if (!Number.isInteger(sheetCount) || sheetCount < 0 || sheetCount > 500) fail('--sheet-count must be 0..500');
      if (sheetCount > 0 && !o.sheet && !o.sheetHtml) fail('--sheet-count needs --sheet <file.csv> and/or --sheet-html <file.html>');
      const secret = o.secret ?? spec.managementSecret;
      if (!(await secretPresent(secret))) fail(`secret ${secret} is not stored — run: eln secret set ${secret} (the workspace management key)`);
      const per = Math.min(parseMoney(o.perSeatLimit, policy.display.krwPerUsd), spec.maxPerSeatMicros);
      const budget = o.budget ? parseMoney(o.budget, policy.display.krwPerUsd) : per * (seats + sheetCount);
      const until = localTime(o.validUntil, policy.display.expiryUtcOffsetMinutes);
      const from = o.validFrom ? localTime(o.validFrom, policy.display.expiryUtcOffsetMinutes) : null;
      if (from && Date.parse(from) >= Date.parse(until)) fail('--valid-from must be before --valid-until');
      if (!/^[a-z0-9][a-z0-9-]{0,23}$/.test(o.keyPrefix)) fail('--key-prefix: lowercase letters, digits, dashes');
      const store = openStore();
      const grant = store.createGrant({ label: o.label ?? `${hostname().split('.')[0]}'s class credit`, provider: o.provider, secretRef: secret, budgetMicros: budget, perSeatMicros: per, expiresAt: until, allow: ['llm-key'], runsPerHour: 0, concurrent: 0, validFrom: from, keyPrefix: o.keyPrefix, workspace: o.workspace ?? spec.workspace });
      const k = policy.display.krwPerUsd;
      out(`grant ${grant.id} · ${grant.label} · ${o.provider} keys ${o.keyPrefix}-001… · per seat ${usdKrw(per, k)} · budget ${usdKrw(budget, k)}${from ? ` · opens ${from}` : ''} · ends ${until}`);
      if (seats > 0) {
        const c = store.share(grant.id, seats, null);
        const link = `${relayBase(policy, o.base)}/g/${c.code}`;
        out(`code  ${c.code}   (${seats} seats — students enter it in the Elanous desktop · keys are made on redeem, so \`eln grant serve\` must run then)`);
        out(`link  ${link}`);
        if (o.qrPng) { const p = resolve(o.qrPng); writeFileSync(p, qrPng(link)); out(`qr    ${p}`); }
      }
      if (sheetCount > 0) {
        const client = await llmKeysClientFor(policy, grant);
        if (!client) { store.close(); fail('management key unreadable'); }
        const r = await mintSheet(store, client!, spec, grant, sheetCount, 'sheet', (t) => qrPng(t, 4));
        out(`sheet ${r.made} key(s) → ${writeSheetFiles(r, o.sheet, o.sheetHtml).join(' · ')} (0600)${r.stopped ? ` · stopped: ${r.stopped}` : ''}`);
      }
      store.close();
      out(`watch: eln grant keys ${grant.id}   ·   withdraw all: eln grant revoke ${grant.id}`);
      out(`fence 2: set the provider workspace budget cap to ≤ ${usdKrw(budget, k)} in its console`);
    });

  g.command('revoke <grant>').description('Stop a grant now (or one seat / one code) — the next call is refused')
    .option('--seat <seatId>').option('--code <code>')
    .action(async (grantId: string, o) => {
      const store = openStore();
      const done = o.seat ? store.revokeSeat(grantId, o.seat) : o.code ? store.revokeCode(grantId, String(o.code).toUpperCase()) : store.revokeGrant(grantId);
      out(done ? `revoked ${o.seat ? `seat ${o.seat}` : o.code ? `code ${o.code}` : `grant ${grantId}`}` : 'nothing to revoke (unknown or already revoked)');
      // key grants: the keys already handed out are disabled at the provider now (a code revoke only stops new seats)
      const grant = store.grant(grantId);
      if (grant && !o.code && store.keys(grantId, { seatId: o.seat, live: true }).length) {
        const client = await llmKeysClientFor(loadGrantPolicy(), grant);
        if (!client) { store.close(); fail(`management key ${grant.secret_ref} is not stored — keys stay live until it is (eln secret set ${grant.secret_ref})`); }
        const w = await withdrawKeys(store, client!, grantId, o.seat);
        out(`keys disabled ${w.disabled}${w.failed ? ` · ${w.failed} could not be disabled — run again` : ''}`);
      }
      store.close();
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
        llmKeysFor: (grant) => llmKeysClientFor(policy, grant),
      });
      // key grants: every 5 minutes pull usage and disable keys past their day (the provider's expiry is the first fence)
      const sweepKeys = async () => {
        for (const gr of store.grants()) {
          if (!policy.llmKeys[gr.provider] || store.keys(gr.id, { live: true }).length === 0) continue;
          try { const c = await llmKeysClientFor(policy, gr); if (c) await syncGrantKeys(store, c, gr.id); } catch { /* next round */ }
        }
      };
      setInterval(() => { void sweepKeys(); }, 300_000); // 출처: 내부 문서 `COMPUTE-GRANT` §9b — expiry sweep cadence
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
      const r = await redeemCode(input, { relay: o.relay ?? ok.relay, install: installId(effectiveInstanceRoot()), name: o.name ?? hostname().split('.')[0]!, seatsPath: seatsPath(),
        onLlm: (llm, ctx) => applyClassLlm(llm, localCodexDeps(), ctx.grant) });
      if (!r.ok) fail(r.message);
      const done = r as Extract<typeof r, { ok: true }>;
      out(`Accepted — Credit by ${done.badge.from} · ${done.badge.left} left · until ${done.badge.until.slice(0, 10)}`);
      if (done.llm) out(done.llm.applied ? 'Codex desktop is set up for this credit — restart Codex (sign in with your ChatGPT account as usual).' : `Codex setup: ${done.llm.detail}`);
      process.exit(0);
    });

  g.command('codex').description('Class credit in Codex desktop: --undo removes what redeem set up (config section ⊕ environment variable)')
    .option('--undo')
    .action(async (o) => {
      const seat = readSeats(seatsPath()).find((s) => s.llm);
      if (!o.undo) { out(seat?.llm ? `Codex uses ${seat.llm.provider} (${seat.llm.model}) as its default provider · key ${seat.llm.envKey} in its .env · until ${seat.llm.expiresAt ?? seat.until}` : 'No class credit on this device.'); return; }
      const envKey = seat?.llm?.envKey ?? Object.values(loadGrantPolicy().llmKeys)[0]?.codex.envKey ?? 'ELANOUS_OPENROUTER_KEY';
      const u = await undoClassLlm(envKey, localCodexDeps(), seat?.grant);
      if (u.notOwner) { out('Codex is set up by another code now — left as it is.'); return; }
      out(`config ${u.configChanged ? 'restored' : 'unchanged'} · ${envKey} ${u.envCleared ? 'removed' : 'could not be removed'}`);
    });

  g.command('release [grant]').description('Give your class seat back (e.g. you have a paid ChatGPT account): key switched off · Codex setup undone')
    .action(async (grant?: string) => {
      const r = await releaseClassSeat({ seatsPath: seatsPath(), codexDeps: localCodexDeps(), grant, out });
      if (!r.ok) fail(r.message);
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
