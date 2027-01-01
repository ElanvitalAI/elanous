import assert from 'node:assert/strict';
import { Command } from 'commander';
import { join } from 'node:path';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { listHomeShortcuts, matchHomeShortcut } from '../../../home/shortcut.js';
import { registerHomeCommands } from '../../../cli/home-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Partial E2 only: sentence execution and its screen receipt are not implemented.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOME-SHORTCUT-BY-ONE-SENTENCE',
  title: 'Home shortcut commands require a Mac',
  async run(ctx) {
    const output: string[] = [], old = console.log;
    const source = getElanousConfigDirOverrideSource(), previous = source ? getElanousConfigDir() : undefined;
    const root = join(ctx.universeRoot, 'home-shortcut');
    try {
      setElanousConfigDir(root);
      console.log = (...args: unknown[]) => { output.push(args.join(' ')); };
      const program = new Command();
      registerHomeCommands(program, undefined, {}, 'win32');
      await program.parseAsync(['node', 'eln', 'home', 'shortcut']);
      assert.deepEqual(output, ['Home shortcuts need a Mac.'], `expected Mac requirement, observed ${JSON.stringify(output)}`);
      ctx.recorder.event('shortcut.platform', { platform: 'win32', output: output[0] });
      output.length = 0;
      const manager = new Command(); registerHomeCommands(manager, undefined, {}, 'darwin');
      await manager.parseAsync(['node', 'eln', 'home', 'shortcut', 'allow', 'Music quieter', '--says', 'quiet please, softer']);
      assert.deepEqual(listHomeShortcuts(root), [{ name: 'Music quieter', phrases: ['quiet please', 'softer'], guests: false }], 'expected exact host-only entry');
      assert.equal(matchHomeShortcut('quiet please', false, root)?.name, 'Music quieter', 'expected the exact listed name');
      assert.equal(matchHomeShortcut('quiet please', true, root), undefined, 'expected host-only entry rejected for a guest');
      assert.equal(matchHomeShortcut('quiet please now', false, root), undefined, 'expected nonmatching sentence rejected');
      await manager.parseAsync(['node', 'eln', 'home', 'shortcut', 'forget', 'Music quieter']);
      assert.deepEqual(listHomeShortcuts(root), [], 'expected entry removed');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { console.log = old; if (previous && source) setElanousConfigDir(previous, source); else resetElanousConfigDir(); }
  },
}];
