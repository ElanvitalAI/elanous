import { describe, expect, test } from 'bun:test';
import { createHash, createPublicKey, verify as edVerify } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import expectFile from '../../worlds/expect/desktop/DOCTOR-REMEDY-CHAOS.json';
import { BASELINE_RED, remedyManifestChecks, remedyMirrorChecks, remedyOfflineKitChecks, remedyPreflightChecks, simWorldScenarios } from './DOCTOR-REMEDY-CHAOS.js';
import type { RemedyManifest, RemedyPorts } from './DOCTOR-REMEDY-CHAOS.ports.js';

const allPass = (checks: Record<string, boolean>) => Object.entries(checks).filter(([, ok]) => !ok).map(([n]) => n);

// A minimal fail-closed reference: proves every check in the battery is satisfiable (the battery is not a wall).
const reference: RemedyPorts = {
  verifyManifest({ manifestBytes, signature, trustedKeys, lastSeenSequence }) {
    const refuse = (code: string, line: string) => ({ ok: false as const, code, line });
    const trusted = trustedKeys.some((k) => {
      try { return signature.length === 64 && edVerify(null, manifestBytes, createPublicKey({ key: Buffer.from(k, 'base64'), format: 'der', type: 'spki' }), signature); } catch { return false; }
    });
    if (!trusted) return refuse('manifest-untrusted', 'Repair parts signature did not verify — nothing applied · update Elanous and retry');
    const m = JSON.parse(Buffer.from(manifestBytes).toString()) as RemedyManifest;
    if (m.sequence <= lastSeenSequence) return refuse('manifest-rollback', 'Repair parts are older than the ones already in use — nothing applied');
    return { ok: true, manifest: m };
  },
  async fetchPart({ part, mirrors, destFile }) {
    for (const m of mirrors) {
      try {
        const b = await m.get(part.name);
        if (b.length === part.size && createHash('sha256').update(b).digest('hex') === part.sha256) {
          writeFileSync(`${destFile}.tmp`, b); renameSync(`${destFile}.tmp`, destFile);
          return { ok: true, mirror: m.id };
        }
      } catch { /* next mirror */ }
    }
    return { ok: false, code: 'parts-unreachable', line: 'Could not download repair parts from any mirror — use the offline repair kit or check the network' };
  },
  async preflight({ endpoints, probe }) {
    const res = await Promise.all(endpoints.map(async (e) => [e, await probe(e)] as const));
    const blocked = res.filter(([, r]) => r !== 'ok');
    if (!blocked.length) return { code: 'ok', line: 'Network ready', blocked: [] };
    const kinds = new Set(blocked.map(([, r]) => r));
    const code = kinds.has('tls-intercepted') ? 'net-tls-intercepted' : blocked.length === endpoints.length && kinds.has('dns') ? 'net-dns'
      : kinds.has('timeout') ? 'net-slow' : 'net-blocked';
    return { code, line: `Cannot reach ${blocked.map(([e]) => e).join(', ')} (${[...kinds].join('/')}) — check proxy or firewall`, blocked: blocked.map(([e]) => e) };
  },
  async openOfflineKit({ kitFile }) {
    if (!existsSync(kitFile)) return { ok: false, code: 'kit-missing', line: 'Offline repair kit not found — download it again' };
    try { JSON.parse(readFileSync(kitFile, 'utf8')); } catch { return { ok: false, code: 'kit-corrupt', line: 'Offline repair kit is damaged — download it again' }; }
    return { ok: false, code: 'kit-unsigned', line: 'Offline repair kit signature missing — download it again' };
  },
};

// Naive: trusts what it is given — the battery must catch it.
const naive: RemedyPorts = {
  verifyManifest: ({ manifestBytes }) => ({ ok: true, manifest: JSON.parse(Buffer.from(manifestBytes).toString()) as RemedyManifest }),
  async fetchPart({ part, mirrors, destFile }) {
    for (const m of mirrors) { try { writeFileSync(destFile, await m.get(part.name)); return { ok: true, mirror: m.id }; } catch { /* next */ } }
    return { ok: false, code: 'x', line: 'failed' };
  },
  preflight: async () => ({ code: 'net-error', line: 'Network error', blocked: [] }),
  openOfflineKit: async () => ({ ok: true, parts: [] }),
};

describe('DOCTOR-REMEDY-CHAOS', () => {
  test('expect file covers every scene · red rows are exactly the baseline-red set', () => {
    const entries = (expectFile as { entries: Record<string, { expect: string; redReason?: string }> }).entries;
    expect(Object.keys(entries).sort()).toEqual(simWorldScenarios.map((s) => `desktop/${s.id}`).sort());
    for (const s of simWorldScenarios) {
      const row = entries[`desktop/${s.id}`]!;
      expect(row.expect).toBe(BASELINE_RED.has(s.id) ? 'red' : 'green');
      if (row.expect === 'red') expect(row.redReason).toBe('baseline-red');
    }
  });

  test('scenes match their expectation on this tree (green passes · baseline red fails with baseline-red)', async () => {
    for (const s of simWorldScenarios) {
      const r = await s.run({ seed: 1, recorder: { event() {} } } as never);
      if (BASELINE_RED.has(s.id)) expect(r).toMatchObject({ ok: false, reason: 'baseline-red' });
      else expect({ id: s.id, r }).toEqual({ id: s.id, r: { ok: true } });
    }
  });

  test('a fail-closed reference port passes the whole remedy battery', async () => {
    expect(allPass(await remedyManifestChecks(reference))).toEqual([]);
    expect(allPass(await remedyMirrorChecks(reference))).toEqual([]);
    expect(allPass(await remedyPreflightChecks(reference))).toEqual([]);
    expect(allPass(await remedyOfflineKitChecks(reference))).toEqual([]);
  });

  test('a naive port (trusts input) is caught by every remedy scene', async () => {
    expect(allPass(await remedyManifestChecks(naive))).toEqual(expect.arrayContaining(['other key refused', 'rollback (older sequence) refused']));
    expect(allPass(await remedyMirrorChecks(naive))).toContain('falls through to the good mirror');
    expect(allPass(await remedyPreflightChecks(naive)).length).toBeGreaterThan(0);
    expect(allPass(await remedyOfflineKitChecks(naive)).length).toBe(3);
  });
});
