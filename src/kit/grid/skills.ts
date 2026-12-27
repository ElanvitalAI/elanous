// The skills an envelope names, read from the start commit of its chunk. The pin is the SHA-256 of the bytes of the SKILL.md there.
// Captain and HQ read the same commit, so both make the same goal, whatever stands in their folders.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { WorkEnvelope } from './envelope.js';

type Pin = WorkEnvelope['skills'][number];

export type SkillSnapshot = { readonly name: string; readonly version: string; readonly sha256: string; readonly bytes: Buffer; /** Its folder in the repository. */ readonly at: string };
export type SkillResolution = { readonly ok: true; readonly skills: readonly SkillSnapshot[] } | { readonly ok: false; readonly reason: string };

function resolveCommittedSkillPins(repo: string, commit: string, pins: readonly Pin[]): SkillResolution {
  if (!pins.length) return { ok: true, skills: [] };
  const git = (...a: string[]): Buffer => { const r = spawnSync('git', a, { cwd: repo, maxBuffer: 64 * 1024 * 1024 }); if (r.status !== 0) throw new Error('git'); return r.stdout; };
  try {
    // A link is no plain file, and git goes through none on the way to one.
    const plain = new Map(git('ls-tree', '-r', '-z', commit, '--', 'plugins/').toString('utf8').split('\0').map(l => /^100(?:644|755) blob ([0-9a-f]{40,64})\t(.+)$/u.exec(l)).filter(m => m !== null).map(m => [m[2]!, m[1]!]));
    const found = new Map<string, { version: string; bytes: Buffer; needsKey: boolean; at: string }[]>();
    for (const [file, blob] of plain) {
      const folder = /^(plugins\/[^/]+)\/plugin\.json$/u.exec(file)?.[1]; if (!folder) continue;
      let data: { version?: unknown; contributes?: { skills?: unknown; connectors?: unknown } };
      try { data = JSON.parse(git('cat-file', 'blob', blob).toString('utf8')) as typeof data; } catch { continue; }
      if (typeof data.version !== 'string' || !Array.isArray(data.contributes?.skills)) continue;
      for (const skill of data.contributes.skills as unknown[]) {
        if (!skill || typeof skill !== 'object') continue;
        const s = skill as { id?: unknown; path?: unknown };
        if (typeof s.id !== 'string' || typeof s.path !== 'string' || !pins.some(p => p.name === s.id)) continue;
        const path = `${folder}/${s.path.replace(/^\.\//u, '')}`, text = path.endsWith('/SKILL.md') ? plain.get(path) : undefined; if (!text) continue;
        // A required connector with secret fields cannot be supplied to a grid body.
        const connectors = data.contributes.connectors;
        const needsKey = Array.isArray(connectors) && connectors.some((c: unknown) => {
          if (!c || typeof c !== 'object') return false;
          const connector = c as { required?: unknown; fields?: unknown };
          return connector.required !== false && Array.isArray(connector.fields) && connector.fields.some((field: unknown) => !!field && typeof field === 'object' && (field as { secret?: unknown }).secret === true);
        });
        found.set(s.id, [...found.get(s.id) ?? [], { version: data.version, bytes: git('cat-file', 'blob', text), needsKey, at: path.slice(0, -'/SKILL.md'.length) }]);
      }
    }
    const resolved: SkillSnapshot[] = [];
    for (const pin of pins) {
      const matches = found.get(pin.name) ?? [];
      if (matches.length !== 1) return { ok: false, reason: `skill ${pin.name} is missing or ambiguous` };
      const match = matches[0]!;
      if (match.version !== pin.version) return { ok: false, reason: `skill ${pin.name} version does not match` };
      if (createHash('sha256').update(match.bytes).digest('hex') !== pin.sha256) return { ok: false, reason: `skill ${pin.name} hash does not match` };
      if (match.needsKey) return { ok: false, reason: `skill ${pin.name} is unusable: it requires a key` };
      resolved.push({ ...pin, bytes: match.bytes, at: match.at });
    }
    return { ok: true, skills: resolved };
  } catch { return { ok: false, reason: 'repository skills could not be read' }; }
}

/** One text per name, version and hash, also when several pieces ask for it. */
export const joinSkills = (...lists: readonly (readonly SkillSnapshot[])[]): SkillSnapshot[] => [...new Map(lists.flat().map(s => [`${s.name}@${s.version} ${s.sha256}`, s])).values()];

/** What a body reads of its skills: the bytes that were hashed, in its goal, so that no body needs a door of its own for them. Every line is marked:
 *  a skill has headings and fences of its own, and those must not open or end a part of the goal. */
export const skillText = (skills: readonly SkillSnapshot[]): string => skills.map(s => [
  `Work by the skill ${s.name}@${s.version}. It says how; the envelope says what, and where the two differ the envelope counts. The other files it names are in ${s.at}.`,
  ...s.bytes.toString('utf8').split(/\r?\n/u).map(line => `| ${line}`)].join('\n')).join('\n\n');
export const teach = <G extends { readonly goal: string }>(goal: G, skills: readonly SkillSnapshot[]): G => skills.length ? { ...goal, goal: `${goal.goal}\n\n${skillText(skills)}` } : goal;

/** Resolve once: the returned bytes are the bytes hashed, not a path to reopen after validation. */
function resolveWorkingSkillPins(repo: string, pins: readonly Pin[]): SkillResolution {
  if (!pins.length) return { ok: true, skills: [] };
  try {
    const root = join(repo, 'plugins');
    if (!lstatSync(root).isDirectory() || lstatSync(root).isSymbolicLink()) return { ok: false, reason: 'repository plugins folder is unavailable' };
    const found = new Map<string, { version: string; bytes: Buffer; needsKey: boolean }[]>();
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const dir = join(root, entry.name), manifest = join(dir, 'plugin.json');
      let data: { version?: unknown; contributes?: { skills?: unknown; connectors?: unknown } };
      try {
        if (!lstatSync(manifest).isFile() || lstatSync(manifest).isSymbolicLink()) continue;
        data = JSON.parse(readFileSync(manifest, 'utf8')) as typeof data;
      } catch { continue; }
      if (typeof data.version !== 'string' || !Array.isArray(data.contributes?.skills)) continue;
      for (const skill of data.contributes.skills as unknown[]) {
        if (!skill || typeof skill !== 'object') continue;
        const s = skill as { id?: unknown; path?: unknown };
        if (typeof s.id !== 'string' || typeof s.path !== 'string' || !pins.some(p => p.name === s.id)) continue;
        const parts = s.path.replace(/^\.\//u, '').split('/');
        if (parts.some(p => !p || p === '.' || p === '..' || p.includes('\\')) || parts.at(-1) !== 'SKILL.md') continue;
        let path = dir, safe = true;
        for (const part of parts) { path = join(path, part); try { const st = lstatSync(path); if (st.isSymbolicLink() || (part === parts.at(-1) ? !st.isFile() : !st.isDirectory())) { safe = false; break; } } catch { safe = false; break; } }
        if (!safe) continue;
        // A required connector with secret fields cannot be supplied to a grid body.
        const connectors = data.contributes.connectors;
        const needsKey = Array.isArray(connectors) && connectors.some((c: unknown) => {
          if (!c || typeof c !== 'object') return false;
          const connector = c as { required?: unknown; fields?: unknown };
          return connector.required !== false && Array.isArray(connector.fields) && connector.fields.some((field: unknown) => !!field && typeof field === 'object' && (field as { secret?: unknown }).secret === true);
        });
        const list = found.get(s.id) ?? []; list.push({ version: data.version, bytes: readFileSync(path), needsKey }); found.set(s.id, list);
      }
    }
    const resolved: SkillSnapshot[] = [];
    for (const pin of pins) {
      const matches = found.get(pin.name) ?? [];
      if (matches.length !== 1) return { ok: false, reason: `skill ${pin.name} is missing or ambiguous` };
      const match = matches[0]!;
      if (match.version !== pin.version) return { ok: false, reason: `skill ${pin.name} version does not match` };
      if (createHash('sha256').update(match.bytes).digest('hex') !== pin.sha256) return { ok: false, reason: `skill ${pin.name} hash does not match` };
      if (match.needsKey) return { ok: false, reason: `skill ${pin.name} is unusable: it requires a key` };
      resolved.push({ ...pin, bytes: match.bytes, at: "" });
    }
    return { ok: true, skills: resolved };
  } catch { return { ok: false, reason: 'repository skills could not be read' }; }
}

export function resolveSkillPins(repo: string, commit: string, pins: readonly Pin[]): SkillResolution;
export function resolveSkillPins(repo: string, pins: readonly Pin[]): SkillResolution;
export function resolveSkillPins(repo: string, commitOrPins: string | readonly Pin[], pins?: readonly Pin[]): SkillResolution {
  return typeof commitOrPins === 'string' ? resolveCommittedSkillPins(repo, commitOrPins, pins ?? []) : resolveWorkingSkillPins(repo, commitOrPins);
}
export function checkSkillPins(repo: string, pins: readonly Pin[]): string | null {
  const result = resolveSkillPins(repo, pins);
  return result.ok ? null : result.reason;
}
