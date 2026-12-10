// SIM-DETACHED-LINT: a sim scene that spawns a detached child must go through the runner's registration door
// (`spawnSceneChild` / `registerSceneChild` in scene-children.ts) — otherwise a killed runner leaves it orphaned
// (12-10 msb1: 275 orphan sidecars · load 80~160). Static check over src/ux-sim/sim-world (tests excluded).
import { expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const ROOT = resolve(import.meta.dir);
const REPO = resolve(ROOT, '../../..');
const DETACHED = /\bdetached\s*:\s*true\b|\bspawn\w*\([^;]*?[{,]\s*detached\s*[,}]/su;
const DOOR = /\b(?:spawnSceneChild|registerSceneChild)\b/u;
const EXEMPT = new Set(['src/ux-sim/sim-world/scene-children.ts']);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(?:ts|mts|mjs|js)$/u.test(name) && !/\.test\.ts$/u.test(name)) out.push(p);
  }
  return out;
}

export function detachedWithoutDoor(text: string): boolean {
  const code = text.split('\n').filter((l) => !/^\s*(?:\/\/|\*|\/\*)/u.test(l)).join('\n');
  return DETACHED.test(code) && !DOOR.test(code);
}

test('lint rule: a detached spawn without the door is caught · with the door or detached:false is fine', () => {
  expect(detachedWithoutDoor("spawn(x, [], { detached: true, stdio: 'ignore' })")).toBe(true);
  expect(detachedWithoutDoor('const detached = true; spawn(x, [], { stdio, detached })')).toBe(true);
  expect(detachedWithoutDoor("spawn(x, [], { detached: true }); registerSceneChild(c.pid)")).toBe(false);
  expect(detachedWithoutDoor("spawnSceneChild(x, [], { stdio: 'ignore' })")).toBe(false);
  expect(detachedWithoutDoor("spawn(x, [], { detached: false })")).toBe(false);
  expect(detachedWithoutDoor('// boots real detached inner sidecars')).toBe(false);
});

test('every sim-world scene that spawns detached registers it with the runner (no allow-list)', () => {
  const offenders = walk(ROOT)
    .map((p) => relative(REPO, p))
    .filter((rel) => !EXEMPT.has(rel) && detachedWithoutDoor(readFileSync(join(REPO, rel), 'utf8')));
  expect(offenders).toEqual([]);
});
