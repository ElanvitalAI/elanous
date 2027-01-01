// EVERY-ASIDE-ABILITY-HAS-OURS-REST-E1 — Aside rows reject commands the project does not have.
// The scene uses the production ledger and the production browser/runtime command names.
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { ASIDE_ABILITY_COMMANDS, ASIDE_ABILITY_LIST, asideAbilityRows, validateAsideAbilityCommands } from '../../../aside/ability-ledger.js';
import { validateAsideAbilityRows, validateAsideTargets } from '../../../aside/remote-targets.js';
import { ASIDE_ABILITY_ROWS } from '../../../browser-shared/aside-abilities.js';
import { registerDesktopVerbs } from '../../../cli/browser-door.js';
import { DESKTOP_BROWSER_TOOL_NAMES } from '../../../tool-runtime/desktop-browser-catalog.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MISSING_ROW_NAME = 'Missing command row';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'EVERY-ASIDE-ABILITY-HAS-OURS-REST-E1',
  title: 'Aside ability rows reject unavailable commands while preserving browser behavior',
  async run(ctx) {
    // These are the real commands supplied by the project: the desktop browser catalog,
    // the configured Aside MCP entry, and the selection runtime wired by tool-runtime/index.
    const availableCommands = new Set<string>([
      ...DESKTOP_BROWSER_TOOL_NAMES,
      'aside.repl',
      'elanous_aside_selection',
    ]);
    const rows = asideAbilityRows(new Set(['ASIDE-DOES-WHAT-OURS-CANNOT-YET']));
    if (rows.length !== ASIDE_ABILITY_LIST.length || rows.some(row => !availableCommands.has(row.command))) {
      return simWorldFailure('the shipped Aside rows do not name available project commands', JSON.stringify(rows));
    }
    try {
      validateAsideAbilityCommands(rows, availableCommands);
    } catch (error) {
      return simWorldFailure('the shipped Aside rows were refused', String(error));
    }

    // Independent negative check: changing only the command to one absent from the
    // project inventory must refuse, and the error must identify the row by name.
    const missing = rows.map(row => ({ name: row.name, command: row.command }));
    missing[0] = { name: MISSING_ROW_NAME, command: 'aside.command-that-project-does-not-have' };
    try {
      validateAsideAbilityCommands(missing, availableCommands);
      return simWorldFailure('an unavailable command row was accepted', MISSING_ROW_NAME);
    } catch (error) {
      const message = String(error);
      if (!message.includes(MISSING_ROW_NAME)) return simWorldFailure('refusal omitted the offending row name', message);
      if (!message.includes('aside.command-that-project-does-not-have')) return simWorldFailure('refusal omitted the unavailable command', message);
    }

    // Pin the already-delivered piece: the browser row remains backed by its own green scene.
    const browser = rows.find(row => row.ability === 'browser');
    if (browser?.command !== ASIDE_ABILITY_COMMANDS.browser || !browser.green || !browser.shownAsYes) {
      return simWorldFailure('the delivered browser row lost its green evidence', JSON.stringify(browser));
    }
    ctx.recorder.event('aside.ability.commands.validated', { rows: rows.length, refusedRow: MISSING_ROW_NAME });

    // E1: baseline aside ability rows and existing registerDesktopVerbs dispatch behavior stay unchanged.
    const sent: unknown[] = [];
    const said: string[] = [];
    const exits: number[] = [];
    const baseline = new Command('browser').exitOverride();
    registerDesktopVerbs(
      baseline,
      line => said.push(line),
      code => { exits.push(code); },
      {
        remote: async (_host: string, verb: string, args: unknown) => {
          sent.push([verb, args]);
          return { ok: true, output: 'opened' };
        },
      } as never,
    );
    const registered = new Set(baseline.commands.map(c => c.name()));
    for (const row of ASIDE_ABILITY_ROWS) {
      if (!registered.has(row.command)) {
        return simWorldFailure('E1: default aside ability row missing from registered commands', row.name);
      }
    }
    await baseline.parseAsync(['open', '--host', 'far-pc', '--no-wait', 'https://one.example'], { from: 'user' });
    if (sent.length !== 1 || said[0] !== 'opened' || exits.at(0) !== undefined) {
      return simWorldFailure('E1: baseline open command dispatch behavior changed', JSON.stringify({ sent, said, exits }));
    }
    await baseline.parseAsync(['open', '--host', 'far-pc', '--no-wait', 'https://one.example', '--url', 'https://two.example'], { from: 'user' });
    if (sent.length !== 1 || !said[1]?.includes('--url') || exits.at(0) !== 1 || exits.at(1) !== undefined) {
      return simWorldFailure('E1: baseline conflicting --url refusal behavior changed', JSON.stringify({ sent, said, exits }));
    }

    // C1 & U1: synthetic aside ability row naming a command we do not have is refused with the row name.
    let unknownError: unknown;
    try {
      registerDesktopVerbs(new Command('browser'), () => {}, () => {}, {
        asideAbilities: [
          { name: 'open', command: 'open' },
          { name: 'phantom-ability', command: 'missing_browser_command' },
        ],
      });
    } catch (err) {
      unknownError = err;
    }
    const unknownMessage = unknownError instanceof Error ? unknownError.message : String(unknownError ?? '');
    if (!unknownError || !unknownMessage.includes('phantom-ability')) {
      return simWorldFailure(
        'C1/U1: row naming an unknown command must be refused with the row name',
        unknownMessage || 'did not throw',
      );
    }

    // U1: synthetic input at the real entry point is refused with the name of the row.
    let syntheticError: unknown;
    try {
      registerDesktopVerbs(new Command('browser'), () => {}, () => {}, { asideAbilities: [{ name: 'synthetic-row', command: 'unknown_cmd' }] });
    } catch (err) {
      syntheticError = err;
    }
    const syntheticMessage = syntheticError instanceof Error ? syntheticError.message : String(syntheticError ?? '');
    if (!syntheticError || !syntheticMessage.includes('synthetic-row')) {
      return simWorldFailure('U1: synthetic input must be refused with the row name', syntheticMessage || 'did not throw');
    }

    // Edge: empty command is also refused with the row name; empty list is accepted.
    let blankError: unknown;
    try {
      registerDesktopVerbs(new Command('browser'), () => {}, () => {}, {
        asideAbilities: [{ name: 'blank-ability', command: '' }],
      });
    } catch (err) {
      blankError = err;
    }
    const blankMessage = blankError instanceof Error ? blankError.message : String(blankError ?? '');
    if (!blankError || !blankMessage.includes('blank-ability')) {
      return simWorldFailure(
        'C1: row naming an empty command must be refused with the row name',
        blankMessage || 'did not throw',
      );
    }

    registerDesktopVerbs(new Command('browser'), () => {}, () => {}, { asideAbilities: [] });

    ctx.recorder.event('aside.abilities.validated', {
      baselineRows: ASIDE_ABILITY_ROWS.length,
      refusedRow: 'phantom-ability',
    });

    const binDir = join(ctx.universeRoot, `aside-ability-bin-${ctx.seed}`);
    mkdirSync(binDir, { recursive: true });
    const prevPath = process.env.PATH;
    try {
      const availableCmd = 'our-browser-cmd';
      const binPath = join(binDir, availableCmd);
      writeFileSync(binPath, '#!/bin/sh\nexit 0\n');
      chmodSync(binPath, 0o755);
      process.env.PATH = `${binDir}:${prevPath ?? ''}`;

      // C1 & U1: A row that names a command we do not have is refused with the name of the row.
      const missingRowName = 'missing-aside-ability';
      let refusedMessage = '';
      try {
        validateAsideAbilityRows([{ name: missingRowName, command: 'nonexistent-project-cmd-e1' }]);
      } catch (error) {
        refusedMessage = error instanceof Error ? error.message : String(error);
      }
      if (!refusedMessage || !refusedMessage.includes(missingRowName)) {
        return simWorldFailure(
          'unavailable command row must be refused with row name',
          `expected error containing "${missingRowName}", got "${refusedMessage}"`,
        );
      }
      ctx.recorder.event('refused-unavailable-command', { rowName: missingRowName, error: refusedMessage });

      // Positive control: a row whose named command is available in this project is accepted.
      const accepted = validateAsideAbilityRows([{ name: 'open-page', command: availableCmd }]);
      if (accepted.length !== 1 || accepted[0]?.name !== 'open-page' || accepted[0]?.command !== availableCmd) {
        return simWorldFailure('available command row must be accepted', JSON.stringify(accepted));
      }

      // E1: existing remote-target validation remains unchanged when ability row validation is added.
      const targets = validateAsideTargets([
        { id: 'mac-a', host: 'minim5', command: ['aside', 'mcp'], capabilities: ['browser', 'repl', 'selection'] },
      ]);
      if (targets.length !== 1 || targets[0]?.id !== 'mac-a') {
        return simWorldFailure('existing validateAsideTargets must remain intact', JSON.stringify(targets));
      }
      ctx.recorder.event('pinned-remote-targets', { count: targets.length, id: targets[0]!.id });

      return { ok: true };
    } finally {
      process.env.PATH = prevPath;
      rmSync(binDir, { recursive: true, force: true });
    }
  },
}];
