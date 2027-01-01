// SERVER-DISK-NAMED-BY-KIND — what fills a server's disk, by kind. Reading only (`eln hand workspace disk`).
// Folders and time limits: graphs/policies/macrophage-hygiene.yaml#disk_kinds. A folder that could not be read is named with its reason:
// a kind whose folder is closed or too large to finish has no size, only «at least» what was seen, and never a 0.
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, statfsSync, type Dirent, type Stats } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { hostPathRoots, resolvePortablePath } from '../host-paths/index.js';
import { policiesDir } from '../ops-values/reader.js';

export interface DiskKindsPolicy {
  readonly kindSeconds: number;
  readonly overallSeconds: number;
  readonly evidenceLimit: number;
  readonly hiddenNames: readonly string[];
  readonly kinds: Readonly<Record<string, readonly string[]>>;
}
export interface DiskKindReading {
  readonly kind: string;
  /** null = not measured to the end. */
  readonly gb: number | null;
  /** What was seen before the reading stopped or met a closed folder. */
  readonly atLeastGb?: number;
  readonly why?: string;
  readonly unread?: readonly string[];
  readonly seconds: number;
  readonly largest: readonly { readonly name: string; readonly gb: number }[];
}
export interface DiskMeasurement {
  readonly total: number;
  readonly free: number;
  readonly used: number;
  /** Used, but in none of the kinds · null while not every kind was measured to the end. */
  readonly unnamed: number | null;
  readonly kinds: readonly DiskKindReading[];
}
export interface DiskMeasureDeps {
  /** Read only these kinds; what is in no kind is then not known. */
  readonly only?: readonly string[];
  readonly nowMs?: () => number;
  readonly home?: string;
  readonly statfs?: (path: string) => { totalBytes: number; usedBytes: number; freeBytes: number };
  readonly readDir?: (path: string) => Dirent[];
  readonly run?: (command: string, args: readonly string[], timeoutMs: number) => { status: number | null; stdout: string; missing: boolean };
}

const gb = (bytes: number): number => Math.round((bytes / 1024 ** 3) * 100) / 100;
const code = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? 'unknown error';
/** Gone between two reads is ordinary on a working server. */
const gone = (error: unknown): boolean => code(error) === 'ENOENT';

export function parseDiskKindsPolicy(text: string): DiskKindsPolicy {
  const raw = (parseYaml(text) as { disk_kinds?: Record<string, unknown> } | null)?.disk_kinds;
  if (!raw) throw new Error('macrophage-hygiene.yaml: disk_kinds is missing');
  const positive = (key: string): number => {
    const value = raw[key];
    if (typeof value !== 'number' || !(value > 0)) throw new Error(`disk_kinds.${key} must be above 0`);
    return value;
  };
  const words = (value: unknown, key: string): string[] => {
    if (!Array.isArray(value) || value.some(word => typeof word !== 'string')) throw new Error(`disk_kinds.${key} must be a list of words`);
    return value as string[];
  };
  return {
    kindSeconds: positive('kind_seconds'), overallSeconds: positive('overall_seconds'), evidenceLimit: positive('evidence_limit'),
    hiddenNames: words(raw.hidden_names, 'hidden_names'),
    kinds: Object.fromEntries(Object.entries((raw.kinds ?? {}) as Record<string, unknown>).map(([kind, folders]) => [kind, words(folders, `kinds.${kind}`)])),
  };
}
export const loadDiskKindsPolicy = (path = join(policiesDir(), 'macrophage-hygiene.yaml')): DiskKindsPolicy => parseDiskKindsPolicy(readFileSync(path, 'utf8'));

function runQuietly(command: string, args: readonly string[], timeoutMs: number): { status: number | null; stdout: string; missing: boolean } {
  const r = spawnSync(command, [...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: Math.max(100, timeoutMs) });
  return { status: r.status, stdout: r.stdout ?? '', missing: (r.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT' };
}

const UNIT: Readonly<Record<string, number>> = { B: 1, KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 };
/** docker prints `12.3GB` in decimal units, one JSON row for each kind. */
function dockerSizes(stdout: string): { name: string; bytes: number }[] | null {
  const rows = stdout.trim().split('\n').map((line) => {
    try {
      const row = JSON.parse(line) as { Type?: string; Size?: string };
      const size = /^([\d.]+)\s*([kKMGT]?B)$/u.exec((row.Size ?? '').trim());
      const bytes = size ? Number(size[1]) * UNIT[size[2]!.toUpperCase()]! : Number.NaN;
      return row.Type && Number.isFinite(bytes) ? { name: row.Type, bytes } : null;
    } catch { return null; }
  });
  return rows.every(row => row !== null) ? rows : null;
}

export function measureDiskKinds(policy: DiskKindsPolicy, deps: DiskMeasureDeps = {}): DiskMeasurement {
  const now = deps.nowMs ?? Date.now, home = deps.home ?? homedir();
  const readDir = deps.readDir ?? ((path: string) => readdirSync(path, { withFileTypes: true }));
  const disk = deps.statfs?.(home) ?? (() => {
    const s = statfsSync(home), block = Number(s.bsize);
    return { totalBytes: Number(s.blocks) * block, usedBytes: (Number(s.blocks) - Number(s.bfree)) * block, freeBytes: Number(s.bavail) * block };
  })();
  const device = lstatSync(home).dev, roots = hostPathRoots({ home, configDir: home });
  const hidden = policy.hiddenNames.map(name => new RegExp(`^${name.replace(/[.+^${}()|[\]\\]/gu, '\\$&').replace(/\*/gu, '.*')}$`, 'iu'));
  const isHidden = (name: string): boolean => hidden.some(pattern => pattern.test(name));
  const lastMs = now() + policy.overallSeconds * 1000;
  const seen = new Set<string>();   // folders, and files with several names: each counts once over all kinds

  const readKind = (kind: string, folders: readonly string[]): DiskKindReading => {
    const startMs = now(), endMs = Math.min(lastMs, startMs + policy.kindSeconds * 1000);
    const largest = new Map<string, number>(), unread: string[] = [];
    let bytes = 0, late = false, why = '';
    if (folders.includes('docker')) {
      const answer = (deps.run ?? runQuietly)('docker', ['system', 'df', '--format', '{{json .}}'], endMs - startMs);
      const sizes = answer.status === 0 && answer.stdout.trim() ? dockerSizes(answer.stdout) : null;
      if (!sizes) why = answer.missing ? 'docker is not on this server; images of another container service are not measured' : 'docker did not say how much it uses';
      for (const row of sizes ?? []) { bytes += row.bytes; largest.set(row.name, row.bytes); }
    } else {
      const open: { path: string; top: string | null }[] = [];
      const take = (path: string, top: string | null, stat: Stats): void => {
        if (stat.isSymbolicLink() || stat.dev !== device) return;
        if (stat.isDirectory() || stat.nlink > 1) {
          if (seen.has(`${stat.ino}`)) return;
          seen.add(`${stat.ino}`);
        }
        // Blocks, not length: a machine image of 100 GB can hold 3.
        const own = stat.blocks * 512;
        bytes += own;
        if (top) largest.set(top, (largest.get(top) ?? 0) + own);
        if (stat.isDirectory()) open.push({ path, top });
      };
      const missed = (path: string, error: unknown): void => {
        if (!gone(error)) unread.push(`${path.split('/').some(isHidden) ? 'a folder whose name is kept back' : path} (${code(error)})`);
      };
      for (const folder of folders) {
        const path = resolvePortablePath(folder, roots, { exists: existsSync });
        try { take(path, null, lstatSync(path)); } catch (error) { missed(path, error); }
      }
      while (open.length) {
        if (now() >= endMs) { late = true; break; }
        const { path, top } = open.pop()!;
        let entries: Dirent[];
        try { entries = readDir(path); } catch (error) { missed(path, error); continue; }
        for (const entry of entries) {
          const child = join(path, entry.name), name = top ?? entry.name;
          try { take(child, name, lstatSync(child)); } catch (error) { missed(child, error); }
        }
      }
      why = [late ? 'the time for this kind was used up' : '', unread.length ? `${unread.length} folder(s) could not be read` : ''].filter(Boolean).join(' · ');
    }
    return {
      kind, gb: why ? null : gb(bytes), ...(why ? { why } : {}), ...(why && bytes ? { atLeastGb: gb(bytes) } : {}),
      ...(unread.length ? { unread: unread.slice(0, policy.evidenceLimit) } : {}),
      seconds: Math.round((now() - startMs) / 10) / 100,
      largest: [...largest].filter(([name]) => !isHidden(name)).sort((a, b) => b[1] - a[1]).slice(0, policy.evidenceLimit).map(([name, size]) => ({ name, gb: gb(size) })),
    };
  };

  const strange = deps.only?.find(kind => !(kind in policy.kinds));
  if (strange !== undefined) throw new Error(`No kind «${strange}». Kinds: ${Object.keys(policy.kinds).join(', ')}`);
  const kinds = Object.entries(policy.kinds).filter(([kind]) => !deps.only || deps.only.includes(kind)).map(([kind, folders]) => readKind(kind, folders));
  const named = deps.only ? null : kinds.reduce<number | null>((sum, k) => sum === null || k.gb === null ? null : sum + k.gb, 0);
  const used = gb(disk.usedBytes);
  return { total: gb(disk.totalBytes), free: gb(disk.freeBytes), used, unnamed: named === null ? null : Math.max(0, Math.round((used - named) * 100) / 100), kinds };
}

export function diskLines(m: DiskMeasurement): string {
  return [
    `disk ${m.total} GB · used ${m.used} GB · free ${m.free} GB · in no kind: ${m.unnamed === null ? 'not known, because not every kind was measured to the end' : `${m.unnamed} GB`}`,
    ...m.kinds.flatMap(k => [
      `  ${k.kind}: ${k.gb === null ? `not measured (${k.why})${k.atLeastGb === undefined ? '' : `, at least ${k.atLeastGb} GB`}` : `${k.gb} GB`}${k.largest.length ? ` · ${k.largest.map(e => `${e.name} ${e.gb} GB`).join(', ')}` : ''}`,
      ...(k.unread ?? []).map(path => `    could not be read: ${path}`),
    ]),
  ].join('\n');
}
