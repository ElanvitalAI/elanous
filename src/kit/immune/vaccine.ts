// ELAN-IMMUNE-OBSERVE-PATROL · live switch (ELAN-HEMATO-IMMUNE §4.5 ③ «자동 적용은 시뮬 재생으로 검증된 기억만»).
//
// Observation: a live federation starts with an empty immune memory, so the queue patrol's first sighting of an antigen
// recalled nothing and refused (`memory-miss`) — the system was wired but never armed. A vaccine is the sim scene that
// replays the antigen with synthetic events: `immune.yaml vaccines[]` names the scene and the commit it passed on, and the
// guardian pulse folds each vaccine into T-memory as one success receipt (idempotent eventId `vaccine:<id>:<sha>`).
// Judgment: the memory grades `auto` only when the replay commit is verified in the running build's history
// (replayVerifier) — an unknown sha leaves the memory unarmed. Recovery: a failing treatment later demotes the memory
// through the ledger's own grading (success rate · undo · false-positive) — the vaccine does not pin the grade.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import type { CaseTreatmentEvent } from './memory-ledger.js';
import type { ImmuneZone } from './types.js';

const ZONES: ReadonlySet<string> = new Set<ImmuneZone>(['queue', 'host', 'ledger', 'pr', 'loop', 'hand', 'spot', 'receipt', 'desktop']);
const SHA40 = /^[0-9a-f]{40}$/u;

export interface Vaccine {
  id: string;
  signature: { zone: ImmuneZone; antigen: string; cause: string };
  treatment: { action: string; undo: string };
  /** sim world scene id that replays the antigen (land/<scene>) */
  scene: string;
  /** commit the scene passed on (full sha) */
  proof_sha: string;
  /** ISO time of the passing replay */
  proven_at: string;
}

/** Parse `vaccines:` — a malformed row is skipped with its reason (never half-armed). */
export function parseVaccines(doc: unknown): { vaccines: Vaccine[]; invalid: Array<{ index: number; reason: string }> } {
  const rows = (doc as { vaccines?: unknown } | null)?.vaccines;
  const vaccines: Vaccine[] = []; const invalid: Array<{ index: number; reason: string }> = [];
  if (rows === undefined) return { vaccines, invalid };
  if (!Array.isArray(rows)) return { vaccines, invalid: [{ index: -1, reason: 'vaccines must be a list' }] };
  rows.forEach((r, index) => {
    const v = r as Partial<Vaccine> | null;
    const s = v?.signature; const t = v?.treatment;
    const reason = !v || typeof v.id !== 'string' || !v.id ? 'id'
      : !s || typeof s.zone !== 'string' || !ZONES.has(s.zone) || typeof s.antigen !== 'string' || !s.antigen || typeof s.cause !== 'string' || !s.cause ? 'signature'
      : !t || typeof t.action !== 'string' || !t.action || typeof t.undo !== 'string' || !t.undo ? 'treatment'
      : typeof v.scene !== 'string' || !v.scene ? 'scene'
      : typeof v.proof_sha !== 'string' || !SHA40.test(v.proof_sha) ? 'proof_sha'
      : typeof v.proven_at !== 'string' || !Number.isFinite(Date.parse(v.proven_at)) ? 'proven_at'
      : null;
    if (reason) invalid.push({ index, reason }); else vaccines.push(v as Vaccine);
  });
  return { vaccines, invalid };
}

/** The vaccines as treatment receipts for the guardian's memory convergence (convergeEvents dedups by eventId). */
export function vaccineEvents(vaccines: readonly Vaccine[]): CaseTreatmentEvent[] {
  return vaccines.map(v => ({
    signature: { ...v.signature, target: `vaccine:${v.scene}` },
    treatment: { action: v.treatment.action, target: `vaccine:${v.scene}`, undo: v.treatment.undo },
    outcome: 'success' as const,
    at: new Date(Date.parse(v.proven_at)).toISOString(),
    eventId: `vaccine:${v.id}:${v.proof_sha}`,
    reason: `vaccine — sim scene ${v.scene} passed on ${v.proof_sha.slice(0, 12)}`,
    simReplaySha: v.proof_sha,
  }));
}

export function readVaccineEvents(policyDir = resolve(import.meta.dir, '../../../graphs/policies')): CaseTreatmentEvent[] {
  return vaccineEvents(parseVaccines(parse(readFileSync(join(policyDir, 'immune.yaml'), 'utf8'))).vaccines);
}

/**
 * A replay sha is verified when it is in the running build's history. A git checkout answers directly; an install
 * first recognizes proofs from its shipped vaccine policy (the package's approved recipe list). Other proofs
 * require its install record (`versions/<dir>/install.json`): equality with the installed commit, or
 * ancestry checked through the recorded source checkout. Missing provenance remains unverified.
 */
export function replayVerifier(codeRoot = resolve(import.meta.dir, '../../..'),
  git: (args: string[]) => number | null = args => spawnSync('git', args, { timeout: 10_000, stdio: 'ignore' }).status): (sha: string) => boolean {
  return sha => {
    if (!SHA40.test(sha)) return false;
    if (existsSync(join(codeRoot, '.git'))) return git(['-C', codeRoot, 'cat-file', '-e', `${sha}^{commit}`]) === 0;
    // Installed packages carry the approved vaccine proofs with their policy assets.
    // Recognize only those shipped proofs; arbitrary memory SHAs still need install ancestry.
    try {
      if (readVaccineEvents(join(codeRoot, 'graphs', 'policies')).some(event => event.simReplaySha === sha)) return true;
    } catch { /* missing package policy: use the installation record below */ }
    let rec: { source?: unknown; commit?: unknown };
    try { rec = JSON.parse(readFileSync(join(codeRoot, '..', '..', 'install.json'), 'utf8')) as typeof rec; } catch { return false; }
    if (typeof rec.commit !== 'string' || !SHA40.test(rec.commit)) return false;
    if (sha === rec.commit) return true;
    if (typeof rec.source !== 'string') return false;
    return git(['-C', rec.source, 'merge-base', '--is-ancestor', sha, rec.commit]) === 0;
  };
}
