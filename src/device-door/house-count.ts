import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { withFileLockSync } from '../storage/file-lock.js';
import type { MakeDoorRule } from './door-rules.js';

type Count = { inside: number; at: number };
function read(path: string): Count | null {
  let raw: string;
  try { raw = readFileSync(path, 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; }
  const v: unknown = JSON.parse(raw);
  if (!v || typeof v !== 'object' || !Number.isSafeInteger((v as Count).inside) || (v as Count).inside < 0 || !Number.isFinite((v as Count).at)) throw new Error('Guest count is unreadable.');
  return v as Count;
}

/** Start a new evening without publishing a number until the first tap. */
export function resetHouseCount(root: string): void {
  const dir = join(root, 'device-door'), path = join(dir, 'guest-count.json');
  mkdirSync(dir, { recursive: true });
  withFileLockSync(`${path}.lock`, () => {
    try { unlinkSync(path); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  }, { breakDeadHolder: true });
}

/** A local owner tap; callers must authenticate before reaching this function. */
export function changeHouseCount(root: string, delta: 1 | -1, now: () => number): void {
  const dir = join(root, 'device-door'), path = join(dir, 'guest-count.json');
  mkdirSync(dir, { recursive: true });
  withFileLockSync(`${path}.lock`, () => {
    const current = read(path), inside = Math.max(0, (current?.inside ?? 0) + delta);
    if (!Number.isSafeInteger(inside)) throw new Error('Guest count is too large.');
    const temp = `${path}.${randomUUID()}.tmp`;
    try { writeFileSync(temp, JSON.stringify({ inside, at: now() }), { mode: 0o600 }); renameSync(temp, path); }
    finally { try { unlinkSync(temp); } catch { /* already renamed */ } }
  }, { breakDeadHolder: true });
}

/** The door accepts taps only from deciding devices; no identities are stored with the number. */
export const houseCount: MakeDoorRule = (house) => {
  if (!house.root) return {};
  const root = house.root, path = join(root, 'device-door', 'guest-count.json');
  let last = '', audience = '';
  const change = (delta: 1 | -1) => { changeHouseCount(root, delta, house.now); house.look(); return { ok: true as const }; };
  return {
    sees: (list, device) => device.kind === 'ipad' && device.may.includes('see') && device.may.includes('decide')
      ? [...list, { i: 'house-guest-count', name: 'Count guests', s: 'ask', ask: 'Guest entered? Yes: in. No: out.', stamp: 'guest-count-1', can: ['yes', 'no'] }] : list,
    decision: (m, device) => {
      if (m.i !== 'house-guest-count') return undefined;
      if (device.kind !== 'ipad' || m.stamp !== 'guest-count-1' || (m.a !== 'yes' && m.a !== 'no')) return { why: 'answer', text: 'The guest count action is invalid.' };
      return change(m.a === 'yes' ? 1 : -1);
    },
    acts: { 'guest-in': { needs: 'decide', do: () => change(1) }, 'guest-out': { needs: 'decide', do: () => change(-1) } },
    looked: () => {
      const count = read(path); if (!count) { last = ''; audience = ''; return; }
      const value = JSON.stringify(count), here = house.here().map((d) => d.id).sort().join(',');
      if (value !== last || here !== audience) { house.tellAll({ k: 'house', inside: count.inside }); last = value; audience = here; }
    },
  };
};
