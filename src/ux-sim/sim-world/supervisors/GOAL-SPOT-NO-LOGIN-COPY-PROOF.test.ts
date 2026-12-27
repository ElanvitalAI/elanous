// SPOT-NO-LOGIN-COPY: a subscription login never sits on a rented spot. 12-10 to 12-22 the 30-min mirror sent Codex, Grok and Claude access
// tokens to every spot with the hand role. Real doors and a real fleet ledger; ssh is recorded, every token is a made-up word.
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mirrorTargets, runNode, type NodeDeps } from '../../../../graphs/loop-agents/guardian/nodes/codex-mirror.js';
import { loadHostTagSchema, type ResourceFacts } from '../../../kit/resource-facts/index.js';
import { CODEX_LEASE_REMOTE_DIR, issueCodexLease, revokeCodexLease, type CodexLeaseDeps } from '../../../secret/codex-lease.js';
import { readLeaseRecords, secretLeaseStorePath } from '../../../secret/lease-store.js';
import { installRemoteCodexAccess, installRemoteCodexAccessBatch, installRemoteCodexCliMirror, installRemoteGrokAccess, installRemoteProviderAccessMirrors,
  type SshRunner } from '../../../task-agent/parent-host.js';

const saved = process.env.ELANOUS_SEAT_STATE, dirs: string[] = [], HOUR = 3_600_000;
const temp = () => { const d = mkdtempSync(join(tmpdir(), 'spot-login-')); dirs.push(d); return d; };
afterEach(() => { if (saved === undefined) delete process.env.ELANOUS_SEAT_STATE; else process.env.ELANOUS_SEAT_STATE = saved;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** HQ state whose spot fleet has one rented spot and one server we keep. */
function seat() {
  const state = temp(), dir = join(state, 'RES/graph-state/spot-workers'); mkdirSync(dir, { recursive: true });
  const ledger = join(dir, 'fleet.json');
  writeFileSync(ledger, JSON.stringify({ workers: [{ host: 'rented', market: 'spot', tailnetIp: '100.64.0.7', publicIp: '192.0.2.7' }, { host: 'fixed', market: 'on-demand', tailnetIp: '100.64.0.70' }] }));
  process.env.ELANOUS_SEAT_STATE = state;
  return { state, ledger };
}
const mirror = { account: 'team',
  elanousAuth: JSON.stringify({ version: 1, providers: { 'openai-codex': { tokens: { accessToken: 'made-up', refreshToken: '', refresh_token: '' } } } }),
  codexAuth: JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: 'made-up', refresh_token: '', refreshToken: '' } }) };
const until = Date.now() + 5 * HOUR;
/** Every function that installs a login on another machine. */
const doors: Record<string, (host: string, ssh: SshRunner) => void> = {
  codex: (host, ssh) => installRemoteCodexAccess({ host, cwd: '/x' }, mirror, ssh),
  'codex accounts': (host, ssh) => installRemoteCodexAccessBatch({ host, cwd: '/x' }, [mirror], ssh),
  'codex cli': (host, ssh) => installRemoteCodexCliMirror({ host, cwd: '/x' }, [mirror], ssh),
  grok: (host, ssh) => installRemoteGrokAccess({ host, cwd: '/x' }, { key: 'made-up', expiresAt: new Date(until).toISOString() }, ssh),
  // the policy keeps Claude home (mirror-push-choose.sim.test.ts), so the login this door may carry is the one asked about
  'provider mirrors': (host, ssh) => installRemoteProviderAccessMirrors({ host, cwd: '/x' }, [{ provider: 'grok', access: 'made-up', expiresAt: until }] as Parameters<typeof installRemoteProviderAccessMirrors>[1], ssh),
};
const REFUSED = /a spot host receives no subscription login/;

test('no door sends a login to a spot, by any of its names; a server we keep still gets one', () => {
  const { ledger, state } = seat(); const sent: string[] = [];
  const ssh: SshRunner = host => { sent.push(host); return { status: 0, stdout: '', stderr: '' }; };
  for (const [name, door] of Object.entries(doors)) {
    for (const host of ['rented', 'RENTED', 'ubuntu@rented', 'rented.', ' Rented.tail.example. ', '100.64.0.7', '192.0.2.7']) expect(() => door(host, ssh), `${name} → ${host}`).toThrow(REFUSED);
    expect(sent).toEqual([]);
    door('fixed', ssh); door('100.64.0.70', ssh); expect(sent.splice(0)).toEqual(['fixed', '100.64.0.70']);
  }
  // An unread ledger clears nobody.
  for (const hide of [() => writeFileSync(ledger, '{'), () => rmSync(ledger)]) {
    hide(); for (const door of Object.values(doors)) expect(() => door('fixed', ssh)).toThrow(REFUSED);
  }
  expect(sent).toEqual([]);
  // A machine with no HQ state rents nothing.
  rmSync(state, { recursive: true }); doors.codex!('fixed', ssh); expect(sent).toEqual(['fixed']);
});

test('the Codex lease refuses a spot on issue and on renewal, before the owner login is read', async () => {
  const { ledger } = seat(); let read = 0; const sent: string[] = [], root = temp();
  const deps: CodexLeaseDeps = { now: Date.now, ownerHost: () => 'hq', isOwnerHost: () => true, ownerStorePath: () => { read++; return join(root, 'owner/auth.json'); }, stateRoot: () => root,
    allowedRoots: () => [], allowedHosts: () => ['rented', 'fixed'], refreshOwnerAccount: async () => { throw new Error('unexpected'); }, newLeaseId: () => 'lease-1',
    ssh: host => { sent.push(host); return { status: 1, stdout: '', stderr: '' }; } };
  for (const renew of [false, true]) await expect(issueCodexLease({ to: 'rented', renew }, deps)).rejects.toMatchObject({ reason: 'spot-host' });
  expect([read, sent]).toEqual([0, []]);
  await expect(issueCodexLease({ to: 'fixed' }, deps)).rejects.not.toMatchObject({ reason: 'spot-host' });   // passes this door, stops at the empty owner store
  // A spot that already holds a lease can still be made to give it back, with or without a readable fleet ledger.
  const store = secretLeaseStorePath(root), row = (leaseId: string) => ({ leaseId, kind: 'oauth', provider: 'codex', account: 'team', owner: 'hq', issuedAt: 1, expiresAt: until,
    target: { kind: 'host', host: 'rented', remoteDir: CODEX_LEASE_REMOTE_DIR } });
  writeFileSync(store, JSON.stringify({ version: 1, leases: [row('old-1')] })); sent.length = 0;
  const back = { ...deps, ssh: (host: string) => { sent.push(host); return { status: 0, stdout: 'ok', stderr: '' }; } };
  expect(revokeCodexLease({ to: 'rented' }, back).revoked).toMatchObject([{ leaseId: 'old-1' }]);
  rmSync(ledger);
  writeFileSync(store, JSON.stringify({ version: 1, leases: [row('old-2')] }));
  expect(revokeCodexLease({ leaseId: 'old-2' }, back).revoked).toMatchObject([{ leaseId: 'old-2' }]);
  expect(sent).toEqual(['rented', 'rented']);
  expect(readLeaseRecords(store).every(r => r.revokedAt !== undefined)).toBe(true);
  await expect(issueCodexLease({ to: 'fixed' }, deps)).rejects.toMatchObject({ reason: 'spot-host' });
});

test('the 30-min mirror leaves a spot with the hand role out and says why', () => {
  const { ledger } = seat();
  const host = (name: string) => ({ host: name, state: 'active', health: 'healthy', registryHealth: 'ready', roles: ['hand', 'gate'], tags: ['role:hand', 'role:gate'], hq: false, source: 'ledger' });
  const facts = { hosts: [host('rented'), host('fixed')] } as unknown as ResourceFacts;
  expect(mirrorTargets(facts, loadHostTagSchema())).toMatchObject({ targets: ['fixed'], skipped: [{ host: 'rented', reason: 'spot' }] });
  // An unread ledger is a failed run with a cause, not a quiet run that mirrored nobody. No login goes out.
  const root = temp(); let pushed = 0;
  const deps: NodeDeps = { stateRoot: root, now: () => new Date(), facts: () => facts, schema: loadHostTagSchema, renewRelay: () => [], push: () => { pushed++; return { rc: 0, line: 'ok' }; } };
  expect(runNode('targets', deps)).toMatchObject({ outcome: 'ok', targets: ['fixed'] });
  expect([runNode('push', deps).outcome, pushed]).toEqual(['ok', 1]);
  writeFileSync(ledger, '{');
  expect(() => runNode('targets', deps)).toThrow();
  expect([runNode('push', deps).outcome, pushed]).toEqual(['error', 1]);
  expect(JSON.stringify(runNode('autopsy', deps))).toContain('targets-failed');
});
