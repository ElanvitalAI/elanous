// DOCTOR-REMEDY-CHAOS ports — the seam where the DOCTOR-REMEDY-CATALOG / NETWORK-PREFLIGHT-CHECK implementation plugs into
// the chaos battery. Until a port is wired here its scene stays expected-red (redReason baseline-red · «port not wired»).
// Wiring = import the real module and return an adapter with this shape; the battery in DOCTOR-REMEDY-CHAOS.ts is unchanged.
//
// Contract the battery holds every port to (대표 12-18 14:1x «다양한 파괴 동작으로 미리 검증»):
//   · a refusal is a code + ONE human line that names the next step · never apply a tampered part · never leave a half state
//   · never loop: one call = at most one attempt per mirror/endpoint · trust anchor = Ed25519 keys given by the caller (test keys)

/** The signed parts manifest: `sequence` only grows (rollback guard) · `parts[].sha256` hex · `size` bytes. */
export interface RemedyManifest {
  readonly schema: 1;
  readonly sequence: number;
  readonly issuedAt: string;
  readonly parts: ReadonlyArray<{ readonly name: string; readonly sha256: string; readonly size: number }>;
}

export type RemedyRefusal = { readonly ok: false; readonly code: string; readonly line: string };

export interface VerifyManifestInput {
  readonly manifestBytes: Uint8Array;
  /** Detached Ed25519 signature over manifestBytes. */
  readonly signature: Uint8Array;
  /** Trusted Ed25519 public keys, SPKI DER base64 (rotation = more than one). */
  readonly trustedKeys: readonly string[];
  /** Highest sequence this device already accepted (0 = none). */
  readonly lastSeenSequence: number;
  readonly now: Date;
}

/** One mirror: resolves the part bytes or throws an Error whose message carries the errno (ENOTFOUND · ETIMEDOUT · …). */
export type RemedyMirror = { readonly id: string; readonly get: (partName: string) => Promise<Uint8Array> };

export interface FetchPartInput {
  readonly part: RemedyManifest['parts'][number];
  readonly mirrors: readonly RemedyMirror[];
  /** Where the verified bytes land; nothing (not even a temp file) may remain there on refusal. */
  readonly destFile: string;
}

export type PreflightProbeResult = 'ok' | 'dns' | 'refused' | 'timeout' | 'tls-intercepted';
export interface PreflightInput {
  /** Endpoint ids the preflight must cover: npm registry · our update domain · each public mirror. */
  readonly endpoints: readonly string[];
  readonly probe: (endpoint: string) => Promise<PreflightProbeResult>;
}
export interface PreflightResult {
  /** 'ok' when every endpoint passes · else a symptom code the remedy catalog keys on. */
  readonly code: string;
  readonly line: string;
  readonly blocked: readonly string[];
}

export interface OpenOfflineKitInput {
  readonly kitFile: string;
  readonly trustedKeys: readonly string[];
  readonly lastSeenSequence: number;
  readonly now: Date;
}

export interface RemedyPorts {
  verifyManifest?: (input: VerifyManifestInput) => { ok: true; manifest: RemedyManifest } | RemedyRefusal;
  fetchPart?: (input: FetchPartInput) => Promise<{ ok: true; mirror: string } | RemedyRefusal>;
  preflight?: (input: PreflightInput) => Promise<PreflightResult>;
  /** Offline repair kit = one file carrying manifest + signature + parts. Returns the parts it would install. */
  openOfflineKit?: (input: OpenOfflineKitInput) => Promise<{ ok: true; parts: readonly string[] } | RemedyRefusal>;
}

/** Wired ports. Empty on origin/main 12-18 — DOCTOR-REMEDY-CATALOG / NETWORK-PREFLIGHT-CHECK PRs fill these in. */
import { verifyManifestPort, fetchPartPort, openOfflineKitPort } from '../../../../apps/desktop/src/doctor-remedy-ports.js';
import { preflightPort } from '../../../cli/network-preflight-port.js';

export function remedyPorts(): RemedyPorts {
  return { verifyManifest: verifyManifestPort, fetchPart: fetchPartPort, openOfflineKit: openOfflineKitPort, preflight: preflightPort };
}
