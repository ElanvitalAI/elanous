/** The manifest contract only. Container creation and safe extraction belong to the pack reader/writer. */
import { DOC_KINDS } from '../doc-kinds.js';

export const PROJECT_EXTENSION = '.elanous';
export const PROJECT_MIME = 'application/vnd.elanous.project+zip';
export const PROJECT_APPLE_TYPE = 'ai.elanous.project';
export const PROJECT_FORMAT = 'elanous-project';
export const PROJECT_FORMAT_VERSION = '1.0';
export const MANIFEST_NAME = 'elanous-project.json';
export const NEWER_VERSION_MESSAGE = '이 파일은 더 새로운 엘라누스로 만든 것이에요';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export interface PackFile { path: string; kind: string; bytes: number; sha256: string; [key: string]: Json }
export interface PackManifest {
  format: string;
  formatVersion: string;
  needs: string[];
  project: { id: string; name: string; madeAt: string; madeBy?: string; [key: string]: Json | undefined };
  files: PackFile[];
  map: Json;
  boards: Json;
  structure: Json;
  collaboration: Json;
  state: Json;
  'left out': Json;
  thumbnail: Json;
  [key: string]: unknown;
}

const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const version = (v: unknown): [bigint, bigint] | null => {
  if (typeof v !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)$/u.test(v)) return null;
  const [major, minor] = v.split('.');
  return [BigInt(major!), BigInt(minor!)];
};
const safePath = (path: string): boolean => path.length > 0 && !path.startsWith('/') && !path.includes('\\') && !/^[a-z]:/iu.test(path) && !path.split('/').some((part) => part === '..' || part === '.' || part === '') && !path.includes('\0');

/** Check the manifest, not the zip or its contents. Unknown fields are permitted. */
export function checkManifest(value: unknown): { ok: true; manifest: PackManifest } | { ok: false; errors: string[] } {
  if (!object(value) || value.format !== PROJECT_FORMAT) return { ok: false, errors: ['Not an Elanous project manifest'] };
  const errors: string[] = [];
  if (!version(value.formatVersion)) errors.push('Invalid formatVersion');
  if (!Array.isArray(value.needs) || !value.needs.every((n) => typeof n === 'string' && n.length > 0)) errors.push('Invalid needs');
  const p = value.project;
  if (!object(p) || !['id', 'name', 'madeAt'].every((k) => typeof p[k] === 'string' && (p[k] as string).length > 0) || (p.madeBy !== undefined && typeof p.madeBy !== 'string')) errors.push('Invalid project');
  if (!Array.isArray(value.files)) errors.push('Invalid files');
  else {
    const paths = new Set<string>();
    for (const file of value.files) {
      if (!object(file) || typeof file.path !== 'string' || !safePath(file.path) || typeof file.kind !== 'string' || !file.kind || !Number.isSafeInteger(file.bytes) || (file.bytes as number) < 0 || typeof file.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(file.sha256)) { errors.push('Invalid file'); continue; }
      if (paths.has(file.path)) errors.push('Duplicate file path: ' + file.path);
      paths.add(file.path);
    }
  }
  for (const key of ['map', 'boards', 'structure', 'collaboration', 'state', 'left out', 'thumbnail']) if (!(key in value)) errors.push('Missing ' + key);
  return errors.length ? { ok: false, errors } : { ok: true, manifest: value as unknown as PackManifest };
}

/** Parse without stripping fields a future reader may know. */
export function readManifest(text: string): ReturnType<typeof checkManifest> {
  try { return checkManifest(JSON.parse(text)); } catch { return { ok: false, errors: ['Invalid JSON'] }; }
}

/** Serialize only a checked manifest; extensions remain intact. */
export function writeManifest(manifest: PackManifest): string {
  const checked = checkManifest(manifest);
  if (!checked.ok) throw new Error(checked.errors.join('; '));
  return JSON.stringify(manifest, null, 2); // not-policy: indentation for a readable manifest
}

/** File kinds are the part names in v1. Unknown needs are reported independently. */
export function canOpen(manifest: PackManifest, thisVersion: string, knownParts: readonly string[] = DOC_KINDS):
  | { ok: false; message: string; neededVersion: string }
  | { ok: true; unknownNeeds: string[]; canShow: string[]; cannotShow: string[] } {
  const fileVersion = version(manifest.formatVersion);
  const readerVersion = version(thisVersion);
  if (!fileVersion || !readerVersion) throw new Error('Invalid version');
  if (fileVersion[0] > readerVersion[0]) return { ok: false, message: NEWER_VERSION_MESSAGE, neededVersion: manifest.formatVersion };
  const known = new Set(knownParts);
  return { ok: true, unknownNeeds: manifest.needs.filter((part) => !known.has(part)), canShow: manifest.files.filter((f) => known.has(f.kind)).map((f) => f.path), cannotShow: manifest.files.filter((f) => !known.has(f.kind)).map((f) => f.path) };
}

/** A local, stdin/stdout manifest inspection command; it never reads or writes project files. */
if (import.meta.main) {
  const { readFileSync } = await import('node:fs');
  try {
    const input: unknown = JSON.parse(readFileSync(0, 'utf8'));
    if (!object(input) || typeof input.action !== 'string') throw new Error('Invalid request');
    if (input.action === 'write') {
      const checked = checkManifest(input.manifest);
      if (!checked.ok) console.log(JSON.stringify(checked));
      else console.log(JSON.stringify({ ok: true, text: writeManifest(checked.manifest) }));
    } else if (input.action === 'open' && typeof input.text === 'string' && typeof input.version === 'string') {
      const checked = readManifest(input.text);
      console.log(JSON.stringify(checked.ok ? { ...canOpen(checked.manifest, input.version), manifest: checked.manifest } : checked));
    } else throw new Error('Invalid request');
  } catch (error) {
    console.log(JSON.stringify({ ok: false, errors: [error instanceof Error ? error.message : String(error)] }));
    process.exitCode = 1;
  }
}
