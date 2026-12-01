// FEDERATION-DYNAMIC-HANDS (#41642) moved hand seats out of `seats:` into `dynamic.hands` (snapshot · match globs). Every
// reader of «the federation's declared seats» must still see them — otherwise HAND-CC-* / HAND-AGY-* (hands not in the seat
// registry) stop being valid checklist owners (`잘못된 담당`) and trusted mail senders. Test universe: temp home only.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dynamicHandSeatIds, isDynamicHandSeat, readWorkspaceFile } from '../els/workspace-config.js';
import { declaredFederationSeats, declaredFederationSeatsStrict } from './seat-mail-trust.js';

const DYNAMIC = `version: 1
seats: { OP: {}, TC: {} }
spaces:
  OP: { coordinator: OP, seats: [TC] }
dynamic:
  hands:
    owner: GUARDIAN
    source: hand-pool
    space: HND
    snapshot:
      note: reference only
      hands:
        - { id: HAND-CC-3, runtime: claude, host: local }
        - { id: hand-agy-1, runtime: agy, host: local }
`;
const NO_DYNAMIC = `version: 1
seats: { OP: {}, TC: {} }
spaces:
  OP: { coordinator: OP, seats: [TC] }
`;

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
function universe(yaml: string): { home: string; cwd: string; stateRoot: string } {
  const root = mkdtempSync(join(tmpdir(), 'fed-dyn-hands-')); roots.push(root);
  const home = join(root, 'home'); const cwd = join(root, 'cwd'); const stateRoot = join(root, 'seat-state');
  mkdirSync(join(home, '.elanous'), { recursive: true }); mkdirSync(cwd, { recursive: true }); mkdirSync(stateRoot, { recursive: true });
  writeFileSync(join(home, '.elanous', 'federation.yaml'), yaml);
  writeFileSync(join(stateRoot, 'seat-registry.json'), JSON.stringify({ version: 1, seats: [] }));
  return { home, cwd, stateRoot };
}

describe('dynamic hands are declared seats', () => {
  test('dynamicHandSeatIds reads snapshot.hands ids (upper-cased) · none without dynamic.hands', () => {
    const u = universe(DYNAMIC);
    const decl = readWorkspaceFile(u.cwd, u.home);
    expect(decl.errors).toEqual([]);
    expect(dynamicHandSeatIds(decl.config)).toEqual(['HAND-CC-3', 'HAND-AGY-1']);
    const plain = universe(NO_DYNAMIC);
    expect(dynamicHandSeatIds(readWorkspaceFile(plain.cwd, plain.home).config)).toEqual([]);
  });

  test('isDynamicHandSeat follows dynamic.hands.match (default HAND-*) — a hand opened after the last export counts', () => {
    const decl = readWorkspaceFile(universe(DYNAMIC).cwd, roots.at(-1) ? join(roots.at(-1)!, 'home') : '');
    expect(isDynamicHandSeat(decl.config, 'HAND-CC-9')).toBe(true);
    expect(isDynamicHandSeat(decl.config, 'hand-agy-7')).toBe(true);
    expect(isDynamicHandSeat(decl.config, 'TC')).toBe(false);
    expect(isDynamicHandSeat(decl.config, 'XHAND-1')).toBe(false);
    const plain = universe(NO_DYNAMIC);
    expect(isDynamicHandSeat(readWorkspaceFile(plain.cwd, plain.home).config, 'HAND-CC-3')).toBe(false);
  });

  test('seat-mail trust: the declared set includes the snapshot hands (cached and strict readers)', () => {
    const u = universe(DYNAMIC);
    const loose = declaredFederationSeats({ ...u, now: 1 });
    expect(['OP', 'TC', 'HAND-CC-3', 'HAND-AGY-1'].every(s => loose.has(s))).toBe(true);
    const strict = declaredFederationSeatsStrict(u);
    expect(strict && ['HAND-CC-3', 'HAND-AGY-1'].every(s => strict.has(s))).toBe(true);
  });
});
