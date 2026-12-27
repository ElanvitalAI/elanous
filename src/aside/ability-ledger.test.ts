import { describe, expect, test } from 'bun:test';
import { ASIDE_ABILITY_LIST, asideAbilityRows, assertYesBackedByGreen } from './ability-ledger.js';
import { validateAsideTargets } from './remote-targets.js';

const OUR_BROWSER_SCENE = 'ASIDE-DOES-WHAT-OURS-CANNOT-YET';

describe('aside ability ledger', () => {
  test('every ability of the list has a row, and the list matches the production validator', () => {
    const rows = asideAbilityRows();
    expect(rows.map(row => row.ability)).toEqual(['browser', 'repl', 'selection']);
    expect(ASIDE_ABILITY_LIST).toEqual(['browser', 'repl', 'selection']);
    // The ledger list is the production closed set, not a drifting copy.
    expect(() => validateAsideTargets([{ id: 't', host: 'h', command: ['x'], capabilities: [...ASIDE_ABILITY_LIST] }])).not.toThrow();
    expect(() => validateAsideTargets([{ id: 't', host: 'h', command: ['x'], capabilities: ['browser', 'nope'] }])).toThrow();
  });

  test('a row without a green scene is never shown as yes', () => {
    const rows = asideAbilityRows();
    for (const row of rows) expect(row.shownAsYes).toBe(false);
  });

  test('a row shows yes only while its own scene is green', () => {
    const proven = asideAbilityRows(new Set([OUR_BROWSER_SCENE]));
    expect(proven.find(row => row.ability === 'browser')).toMatchObject({ green: true, shownAsYes: true });
    expect(proven.filter(row => row.shownAsYes)).toHaveLength(1);
    // An unrelated green scene (even this scene itself) never flips another row.
    const unrelated = asideAbilityRows(new Set([OUR_BROWSER_SCENE, 'EVERY-ASIDE-ABILITY-HAS-OURS-REST-U1']));
    expect(unrelated.filter(row => row.shownAsYes)).toHaveLength(1);
    expect(unrelated.find(row => row.ability === 'repl')!.shownAsYes).toBe(false);
    expect(unrelated.find(row => row.ability === 'selection')!.shownAsYes).toBe(false);
  });

  test('a forged yes without green is refused at the render gate', () => {
    expect(() => assertYesBackedByGreen(asideAbilityRows(new Set([OUR_BROWSER_SCENE])))).not.toThrow();
    expect(() => assertYesBackedByGreen([
      { ability: 'repl', oursScene: null, green: false, shownAsYes: true },
    ])).toThrow('shows yes without a green scene');
    expect(() => assertYesBackedByGreen([
      { ability: 'repl', oursScene: 'NOT-GREEN-ANYWHERE', green: false, shownAsYes: true },
    ])).toThrow('shows yes without a green scene');
  });
});
