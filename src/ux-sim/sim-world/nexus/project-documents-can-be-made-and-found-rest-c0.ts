import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerDesignCommands } from '../../../cli/design-cli.js';
import { simWorldScenarios as planningScenarios } from './appw-docs-write-set.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROJECT-DOCUMENTS-CAN-BE-MADE-AND-FOUND-REST-C0',
  title: 'Create and find project documents',
  async run(ctx) {
    // Run the delivered planning path, including its edit-preservation checks.
    const planned = await planningScenarios[0]!.run(ctx);
    if (!planned.ok) return planned;
    assert.deepEqual(planned, { ok: true });
    const project = join(ctx.universeRoot, 'project');
    async function runDocs(...args: string[]) {
      const lines: string[] = [], errors: string[] = [];
      const program = new Command();
      registerDesignCommands(program, { out: line => lines.push(line), fail: line => errors.push(line) });
      await program.parseAsync(['design', 'docs', ...args, '--project', project], { from: 'user' });
      assert.deepEqual(errors, []);
      return lines;
    }
    const listing = await runDocs('ls');
    assert.ok(listing.some(line => line.startsWith('docs/04-backend.md\tmarkdown\t')), 'created backend document must be listed');
    const contents = await runDocs('see', 'docs/04-backend.md');
    assert.match(contents.join('\n'), /API-book/);
    ctx.recorder.event('project-documents.created-and-found', { path: 'docs/04-backend.md' });
    return { ok: true };
  },
}];
