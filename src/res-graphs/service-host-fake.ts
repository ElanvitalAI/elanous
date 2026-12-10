/**
 * GUARDIAN-SERVICE-HOST — a fake cloud for the sim world and the test universe (ELANOUS_SERVICE_CLOUD_FAKE=<state.json>).
 * It keeps the same idempotency contract as the GCP seam (ensure = no duplicate · delete = no-op when absent) and can be told
 * to fail one step once (`failOnce`) so the resume path is exercised. Never wired to a real provider.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { ServiceCloud, ServiceTarget } from './service-host.js';

export interface FakeCloudState {
  identities: string[]; bindings: string[]; addresses: Record<string, string>; firewalls: string[]; instances: string[];
  zones: Array<{ name: string; dnsName: string }>; records: Record<string, string>; tailnet: string[];
  /** step name → fail the next call once */
  failOnce: string[]; calls: string[]; nextIp: number;
  /** instance names an org policy refuses an external IP (preflight) */
  blockedInstances?: string[];
}
export const emptyFakeState = (zones: FakeCloudState['zones'] = []): FakeCloudState => ({
  identities: [], bindings: [], addresses: {}, firewalls: [], instances: [], zones, records: {}, tailnet: [], failOnce: [], calls: [], nextIp: 10,
});

export function fakeServiceCloud(state: FakeCloudState, persist: () => void = () => {}): ServiceCloud {
  const op = <T>(name: string, fn: () => T): T => {
    state.calls.push(name);
    const i = state.failOnce.indexOf(name);
    if (i >= 0) { state.failOnce.splice(i, 1); persist(); throw new Error(`fake ${name} failed`); }
    const out = fn(); persist(); return out;
  };
  const add = (list: string[], v: string) => { if (!list.includes(v)) list.push(v); };
  const drop = (list: string[], v: string) => { const i = list.indexOf(v); if (i >= 0) list.splice(i, 1); };
  return {
    preflight: (t) => (state.blockedInstances ?? []).includes(t.names.instance) ? [`org policy does not allow ${t.names.instance}`] : [],
    ensureIdentity: (t) => op('identity', () => { add(state.identities, t.names.saEmail); return t.names.saEmail; }),
    grantSecret: (_t, email, s) => op('grant-secret', () => add(state.bindings, `${s}>${email}`)),
    revokeSecret: (_t, email, s) => op('revoke-secret', () => drop(state.bindings, `${s}>${email}`)),
    ensureAddress: (t) => op('address', () => {
      state.addresses[t.names.address] ??= `203.0.113.${state.nextIp++}`;
      return { name: t.names.address, ip: state.addresses[t.names.address]! };
    }),
    ensureFirewalls: (t) => op('firewall', () => { add(state.firewalls, t.names.fwWeb); add(state.firewalls, t.names.fwIap); return [t.names.fwWeb, t.names.fwIap]; }),
    ensureInstance: (t) => op('instance', () => { add(state.instances, t.names.instance); return t.names.instance; }),
    findDnsZone: (_t, fqdn) => {
      const host = `${fqdn}.`;
      return state.zones.filter((z) => host === z.dnsName || host.endsWith(`.${z.dnsName}`)).sort((a, b) => b.dnsName.length - a.dnsName.length)[0]?.name ?? null;
    },
    ensureDns: (_t, zone, fqdn, ip) => op('dns', () => {
      const have = state.records[`${zone}:${fqdn}`];
      if (have && have !== ip) throw new Error(`${fqdn} already points elsewhere (${have}) — not ours, left untouched`);
      state.records[`${zone}:${fqdn}`] = ip;
    }),
    joinTailnet: (t, key) => op('tailnet', () => { if (!key) throw new Error('no key'); add(state.tailnet, t.names.base); return t.names.base; }),
    leaveTailnet: (t) => op('tailnet-leave', () => drop(state.tailnet, t.names.base)),
    deleteDns: (_t, zone, fqdn, ip) => op('dns-delete', () => { if (state.records[`${zone}:${fqdn}`] === ip) delete state.records[`${zone}:${fqdn}`]; }),
    deleteInstance: (t) => op('instance-delete', () => drop(state.instances, t.names.instance)),
    deleteFirewalls: (t) => op('firewall-delete', () => { drop(state.firewalls, t.names.fwWeb); drop(state.firewalls, t.names.fwIap); }),
    deleteAddress: (t) => op('address-delete', () => { delete state.addresses[t.names.address]; }),
    deleteIdentity: (t) => op('identity-delete', () => drop(state.identities, t.names.saEmail)),
    leftovers: (t: ServiceTarget, dns, secrets) => {
      const left: string[] = [];
      if (state.instances.includes(t.names.instance)) left.push(`instance ${t.names.instance}`);
      if (state.addresses[t.names.address]) left.push(`address ${t.names.address}`);
      for (const f of [t.names.fwWeb, t.names.fwIap]) if (state.firewalls.includes(f)) left.push(`firewall ${f}`);
      if (state.identities.includes(t.names.saEmail)) left.push(`service account ${t.names.saId}`);
      if (dns && state.records[`${dns.zone}:${dns.fqdn}`] === dns.ip) left.push(`dns ${dns.fqdn}`); // same rule as deleteDns
      for (const s of secrets) if (state.bindings.includes(`${s.secret}>${s.email}`)) left.push(`secret binding ${s.secret}`);
      if (state.tailnet.includes(t.names.base)) left.push(`tailnet ${t.names.base}`);
      return left;
    },
  };
}

/** The test universe door: a JSON state file named by ELANOUS_SERVICE_CLOUD_FAKE (created with one example zone). */
export function fakeServiceCloudFromEnv(path = process.env.ELANOUS_SERVICE_CLOUD_FAKE ?? ''): ServiceCloud {
  if (!path) throw new Error('ELANOUS_SERVICE_CLOUD_FAKE not set');
  const state: FakeCloudState = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : emptyFakeState([{ name: 'example-zone', dnsName: 'example.test.' }]);
  const persist = () => writeFileSync(path, JSON.stringify(state, null, 1), { mode: 0o600 });
  persist();
  return fakeServiceCloud(state, persist);
}
