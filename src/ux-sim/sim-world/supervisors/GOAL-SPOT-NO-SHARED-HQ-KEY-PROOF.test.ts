import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, test } from 'bun:test';
import { hqKeyRefusal, liveRelayKit, loadSpotPolicy } from '../../../res-graphs/spot-workers';
import { issueStaticLease, renewAllowedStaticLeases, renewStaticLease, type StaticLeaseDeps } from '../../../secret/static-lease';
import { spotWorld } from '../fleet/guardian-spot-workers';

const REFUSED = 'a spot host receives no shared HQ key';
const saved = { PATH: process.env.PATH, ELANOUS_SEAT_STATE: process.env.ELANOUS_SEAT_STATE };
const dirs: string[] = [];
const temp = () => { const d = mkdtempSync(join(tmpdir(), 'spot-key-')); dirs.push(d); return d; };
afterEach(() => { Object.assign(process.env, saved); if (!saved.ELANOUS_SEAT_STATE) delete process.env.ELANOUS_SEAT_STATE;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
/** A seat state whose spot fleet has one rented spot and one fixed server. */
function seat(): { state: string; root: string } {
  const state = temp(); const root = join(state, 'RES', 'graph-state');
  mkdirSync(join(root, 'spot-workers'), { recursive: true });
  const row = { state: 'ready', transport: 'tailnet' };
  writeFileSync(join(root, 'spot-workers', 'fleet.json'), JSON.stringify({ workers: [
    { ...row, host: 'rented', market: 'spot' }, { ...row, host: 'fixed', market: 'on-demand' }] }));
  return { state, root };
}

test('the lease door refuses an allow-listed spot on issue, renewal and the allow-list sweep', async () => {
  const { state } = seat(); process.env.ELANOUS_SEAT_STATE = state;
  const written: string[] = []; const configDir = temp(); let spotHost: ((h: string) => boolean) | undefined = () => false;
  const deps = (): StaticLeaseDeps => ({ configDir: () => configDir, policy: () => ({ allowedHosts: ['rented', 'fixed'] }), log() {},
    readSourceValue: async () => 'fixture', ...(spotHost ? { spotHost } : {}),
    tailnetStatus: () => ({ BackendState: 'Running', Peer: Object.fromEntries(['rented', 'fixed'].map((h, i) =>
      [h, { HostName: h, DNSName: `${h}.sim.invalid.`, TailscaleIPs: [`100.64.0.${i + 1}`], Online: true }])) }),
    ssh: dest => { written.push(dest); return { status: 0 }; } });
  // Both held a lease from before the rule.
  for (const to of ['rented', 'fixed']) expect(await issueStaticLease({ id: 'brain-relay', to }, deps())).toMatchObject({ ok: true });
  written.length = 0; spotHost = undefined; // the real reader of the fleet ledger
  const no = { ok: false, reason: 'spot-host', detail: REFUSED };
  for (const id of ['brain-relay', 'openrouter']) expect(await issueStaticLease({ id, to: 'rented' }, deps())).toMatchObject(no);
  expect(await renewStaticLease({ id: 'brain-relay', to: 'rented' }, deps())).toMatchObject(no);
  expect(await renewAllowedStaticLeases({ id: 'brain-relay' }, deps())).toMatchObject([no, { ok: true, action: 'fresh' }]);
  expect(written).toEqual([]);
  expect(await issueStaticLease({ id: 'brain-relay', to: 'fixed' }, deps())).toMatchObject({ ok: true });
  expect(written).toEqual(['fixed.sim.invalid']);
  // Whatever hides the ledger or the row's market refuses, on issue and on renewal.
  const dir = join(state, 'RES/graph-state/spot-workers'), ledger = join(dir, 'fleet.json');
  const row = (market?: string) => JSON.stringify({ workers: ['rented', 'fixed'].map(host => ({ host, state: 'ready', ...(market ? { market } : {}) })) });
  written.length = 0;
  for (const hide of [() => writeFileSync(ledger, '{'), () => writeFileSync(ledger, '{}'), () => writeFileSync(ledger, row()), () => writeFileSync(ledger, row('odd')),
    () => rmSync(ledger), () => mkdirSync(ledger), () => { rmSync(dir, { recursive: true }); symlinkSync(dir, dir); },
    () => rmSync(dir), () => rmSync(join(state, 'RES'), { recursive: true })]) {
    hide();
    for (const renew of [issueStaticLease, renewStaticLease]) expect(await renew({ id: 'brain-relay', to: 'fixed' }, deps())).toMatchObject(no);
    expect(await renewAllowedStaticLeases({ id: 'brain-relay' }, deps())).toMatchObject([no, no]);
  }
  expect(written).toEqual([]);
  // No HQ state at all: a customer's own machine rents nothing and keeps leasing to its hosts.
  rmSync(state, { recursive: true });
  expect(await issueStaticLease({ id: 'brain-relay', to: 'fixed' }, deps())).toMatchObject({ ok: true });
});

test('the live relay renewal runs no command for a spot and renews a fixed server', async () => {
  const { state, root } = seat(); process.env.ELANOUS_SEAT_STATE = state;
  const bin = temp(); const log = join(bin, 'calls');
  for (const name of ['eln', 'ssh']) writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> '${log}'\n`, { mode: 0o755 });
  writeFileSync(log, ''); process.env.PATH = `${bin}${delimiter}${saved.PATH}`;
  const kit = liveRelayKit(root, temp(), loadSpotPolicy());
  expect(await kit.renew('rented')).toEqual({ ok: false, detail: REFUSED });
  expect(readFileSync(log, 'utf8')).toBe('');
  expect(await kit.renew('fixed')).toEqual({ ok: true, detail: 'renewed' });
  expect(readFileSync(log, 'utf8')).toBe('eln secret lease brain-relay --to fixed --renew\n');
}, 60_000);

for (const proof of [false, true]) test(`onboarding names the refusal ${proof ? 'with' : 'without'} an image proof and asks for no key`, async () => {
  const asked: string[] = []; let root = '';
  const w = spotWorld(temp(), { lease: async host => { asked.push(host); return { ok: true, detail: '' }; }, keyRefusal: host => hqKeyRefusal(root, host),
    gateMinutes: 9, stageSlots: () => ({ stages: { land: { blocked: 'host-room', cap: 1, kpi: { waitPerSlot: 12 } } } }) });
  root = w.root;
  if (proof) {
    mkdirSync(join(root, 'spot-workers', 'hand-proof'), { recursive: true });
    for (const o of w.deps().policy.offers) writeFileSync(join(root, 'spot-workers', 'hand-proof', `${o.imageFamily}.json`),
      JSON.stringify({ imageFamily: o.imageFamily, host: 'earlier', batch: 'b', at: 'x', envelopes: [] }));
  }
  w.tick(25); w.setPressure(true);
  await w.walk('guardian-spot-workers');
  const worker = w.fleet().workers[0]!;
  expect([worker.market, worker.state, worker.handHeld]).toEqual(['spot', 'ready', REFUSED]);
  expect(w.registry[worker.host]?.roles).toEqual(['gate', 'test']);
  expect(w.events().find(e => e.kind === 'onboard')).toMatchObject({ host: worker.host, handHeld: REFUSED });
  expect(asked).toEqual([]);
});
