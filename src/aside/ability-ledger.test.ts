import { describe, expect, test } from 'bun:test';
import { ASIDE_ABILITY_COMMANDS, ASIDE_ABILITY_LIST, asideAbilityRows, assertYesBackedByGreen, validateAsideAbilityCommands } from './ability-ledger.js';
import { validateAsideTargets } from './remote-targets.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios as mergedScene } from '../ux-sim/sim-world/browser/every-aside-ability-has-ours-rest-e1.js';
import { simWorldScenarios as followOnScene } from '../ux-sim/sim-world/browser/every-aside-ability-has-ours-rest-e1-rest-e1.js';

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

  test('an unavailable command is refused with the offending row name', () => {
    expect(() => validateAsideAbilityCommands([
      { name: 'Selection from Aside', command: ASIDE_ABILITY_COMMANDS.selection },
      { name: 'Missing command row', command: 'aside.not-a-command' },
    ], new Set([ASIDE_ABILITY_COMMANDS.selection]))).toThrow('Missing command row');
    expect(() => validateAsideAbilityCommands([
      { name: 'Missing command row', command: 'aside.not-a-command' },
    ], new Set([ASIDE_ABILITY_COMMANDS.selection]))).toThrow('aside.not-a-command');
  });

  test('both merged and follow-on scenes retain their contracts', async () => {
    const root = mkdtempSync(join(tmpdir(), 'aside-merge-'));
    const events: string[] = [];
    try {
      const context = { universeRoot: root, seed: 1, recorder: { event(name: string) { events.push(name); } } } as never;
      expect(await mergedScene[0]!.run(context)).toEqual({ ok: true });
      expect(events).toContain('aside.ability.commands.validated');
      expect(events).toContain('pinned-remote-targets');
      expect(await followOnScene[0]!.run(context)).toEqual({ ok: true });
      expect(events).toContain('ability-ledger.e1');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('a forged yes without green is refused at the render gate', () => {
    expect(() => assertYesBackedByGreen(asideAbilityRows(new Set([OUR_BROWSER_SCENE])))).not.toThrow();
    expect(() => assertYesBackedByGreen([
      { name: 'repl', ability: 'repl', command: 'aside.repl', oursScene: null, green: false, shownAsYes: true },
    ])).toThrow('shows yes without a green scene');
    expect(() => assertYesBackedByGreen([
      { name: 'repl', ability: 'repl', command: 'aside.repl', oursScene: 'NOT-GREEN-ANYWHERE', green: false, shownAsYes: true },
    ])).toThrow('shows yes without a green scene');
  });
});
