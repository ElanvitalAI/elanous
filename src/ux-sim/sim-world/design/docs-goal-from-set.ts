import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Command } from 'commander';
import { registerDesignCommands } from '../../../cli/design-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-GOAL-FROM-SET',
  title: 'A person chooses requirements from a document set for a goal',
  async run(ctx) {
    const root = await mkdtemp(join(tmpdir(), 'docs-goal-'));
    const docs = {
      'requirements.md': '# Requirements\n\n### REQ-1 Book a room\n\nA visitor books a room.\n\n### REQ-2 Cancel a booking\n\nA visitor cancels a booking.\n\n### REQ-3 Order lunch\n\nA visitor orders lunch.\n',
      'backend.md': '# Backend\n\n### API-book\n\nHandles REQ-1 and REQ-2.\n\n### API-lunch\n\nHandles REQ-3.\n',
      'data.md': '# Data\n\n| TBL-booking | REQ-1 and REQ-2 |\n| TBL-lunch | REQ-3 |\n',
    };
    try {
      await mkdir(join(root, 'docs'));
      for (const [name, text] of Object.entries(docs)) await writeFile(join(root, 'docs', name), text);
      const lines: string[] = [], errors: string[] = [];
      const ask = async (...ids: string[]) => {
        const program = new Command();
        registerDesignCommands(program, { out: line => lines.push(line), fail: line => errors.push(line) });
        await program.parseAsync(['design', 'docs', 'goal', ...ids, '--project', root], { from: 'user' });
      };
      await ask('REQ-1', 'REQ-2');
      if (errors.length || !lines.length) return { ok: false, diff: `U1: goal request failed: ${errors.join(', ')}` };
      const goal = lines.at(-1)!;
      const expected = ['A visitor books a room.', 'A visitor cancels a booking.', 'API-book', 'TBL-booking', ...Object.entries(docs).flatMap(([name, text]) => [`docs/${name}`, createHash('sha256').update(text).digest('hex')])];
      if (expected.some(part => !goal.includes(part))) return { ok: false, diff: 'C1: chosen sentences, references or document versions are missing' };
      if (['REQ-3', 'API-lunch', 'TBL-lunch', 'orders lunch'].some(part => goal.includes(part))) return { ok: false, diff: 'C2: unchosen material appears' };
      await ask('REQ-1', 'REQ-999');
      const refused = errors.some(error => error.includes('REQ-999'));
      if (!refused) return { ok: false, diff: 'E1: unknown requirement was not refused by name' };
      ctx.recorder.event('docs-goal', { selected: ['REQ-1', 'REQ-2'], refused: 'REQ-999' });
      return { ok: true };
    } finally { await rm(root, { recursive: true, force: true }); }
  },
}];
