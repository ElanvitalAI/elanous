import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerDesignCommands } from '../../../cli/design-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-CLI-LIST-SEE-OPEN',
  title: 'A terminal lists and reads project documents',
  async run(ctx) {
    const folder = join(ctx.universeRoot, 'project');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'note.md'), 'Hello');
    const boxes = ['one', 'two', 'three'].flatMap((id) => [
      { id, type: 'rectangle', x: 0, y: 0, width: 100, height: 50 },
      { id: `${id}-text`, type: 'text', containerId: id, text: id.toUpperCase(), x: 0, y: 0, width: 20, height: 20 },
    ]);
    writeFileSync(join(folder, 'map.excalidraw'), JSON.stringify({ type: 'excalidraw', elements: [...boxes,
      { id: 'a', type: 'arrow', x: 0, y: 0, width: 1, height: 1, startBinding: { elementId: 'one' }, endBinding: { elementId: 'two' } },
      { id: 'b', type: 'arrow', x: 0, y: 0, width: 1, height: 1, startBinding: { elementId: 'two' }, endBinding: { elementId: 'three' } },
    ] }));
    const run = async (...args: string[]) => {
      const lines: string[] = [], errors: string[] = [], program = new Command();
      registerDesignCommands(program, { out: (line) => lines.push(line), fail: (line) => errors.push(line) });
      await program.parseAsync(['design', 'docs', ...args, '--project', folder], { from: 'user' });
      return { lines, errors };
    };
    const ls = await run('ls'), see = await run('see', 'map.excalidraw'), outside = await run('see', '../note.md');
    const checks: Array<[string, boolean, unknown]> = [
      ['two documents with kinds', ls.lines.length === 2 && ls.lines.some((s) => s.includes('note.md\tmarkdown')) && ls.lines.some((s) => s.includes('map.excalidraw\texcalidraw')), ls],
      ['three labels and two bound arrows', ['ONE', 'TWO', 'THREE', 'from "one" to "two"', 'from "two" to "three"'].every((s) => see.lines.join('\n').includes(s)), see],
      ['outside path refused', outside.errors.some((s) => s.includes('outside')), outside],
    ];
    const failed = checks.filter(([, ok]) => !ok).map(([name, , actual]) => `${name}: expected success, got ${JSON.stringify(actual)}`);
    return failed.length ? simWorldFailure(failed.join('\n'), failed[0]) : { ok: true };
  },
}];
