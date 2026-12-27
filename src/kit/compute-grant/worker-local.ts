import { readFileSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join, posix, win32 } from 'node:path';
import { parse } from 'yaml';
import { ownerOnly } from './owner-only.js';
import { policiesDir } from '../ops-values/reader.js';

export function workerPolicy() {
  const p = parse(readFileSync(join(policiesDir(), 'compute-grant.yaml'), 'utf8')).worker;
  if (p?.identity_kinds?.spot !== 'imds' || p?.identity_kinds?.owned !== 'device-ed25519' ||
    !Array.isArray(p.enrollment_tags) || !Array.isArray(p.bodies)) throw Error('Invalid worker policy');
  p.max_capabilities = Math.max(1, Math.min(32, Number(p.max_capabilities) || 1));
  p.capability_chars = Math.max(1, Math.min(64, Number(p.capability_chars) || 1));
  return p as { identity_kinds: { spot: string; owned: string }; enrollment_tags: string[]; task_name: string;
    max_capabilities: number; capability_chars: number; legacy_capabilities: string[]; default_requirements: string[]; required_capabilities: Record<string, string[]>;
    key_file: string; token_file: string; run_dirs: Record<string, string>; bodies: string[] };
}
export function workerRunDir(platform: NodeJS.Platform = process.platform, env = process.env) {
  const dir = workerPolicy().run_dirs[platform];
  if (!dir) throw Error('Unsupported worker platform');
  if (platform === 'darwin') {
    if (!env.HOME || !posix.isAbsolute(env.HOME)) throw Error('Missing HOME');
    return posix.join(env.HOME, dir);
  }
  if (platform !== 'win32') return dir;
  if (!env.LOCALAPPDATA || !win32.isAbsolute(env.LOCALAPPDATA)) throw Error('Missing LOCALAPPDATA');
  return win32.join(env.LOCALAPPDATA, dir);
}
export const brainTokenPath = () => join(workerRunDir(), workerPolicy().token_file);
export function installBrainToken(token: string, path = brainTokenPath(), protect = ownerOnly(process.platform)) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  if (process.platform === 'win32') protect(dirname(path));
  writeFileSync(path, '', { mode: 0o600, flag: 'wx' });
  try { protect(path); writeFileSync(path, token); }
  catch (error) { rmSync(path, { force: true }); throw error; }
}
export function workerCapabilities(platform: NodeJS.Platform = process.platform, which = Bun.which) {
  return [platform === 'win32' ? 'os:windows' : 'posix', 'review-relay', 'argv', 'mission',
    ...workerPolicy().bodies.filter(body => which(body)).map(body => 'body:' + body)];
}
