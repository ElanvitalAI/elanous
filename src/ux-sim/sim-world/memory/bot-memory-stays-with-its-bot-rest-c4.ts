import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { recallBotNotes } from '../../../bot-memory/recall.js';
import { simWorldScenarios as original } from './bot-memory-stays-with-its-bot.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BOT-MEMORY-STAYS-WITH-ITS-BOT-REST-C4',
  title: 'Unreadable bot memory differs from empty memory',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'c4');
      mkdirSync(join(root, 'bots', 'empty'), { recursive: true });
      const empty = await recallBotNotes(root, 'empty', { kind: 'chat' });
      // A readable empty store has no notes, omissions, or exclusions.
      if (JSON.stringify(empty) !== '{"notes":[],"omitted":{"count":0,"reasons":{"expired":0,"private":0,"unreadable":0}},"exclusions":[]}') throw new Error('readable empty store was not empty');
      // A store that has not been created yet is also empty, not a read failure.
      const missing = await recallBotNotes(root, 'missing', { kind: 'chat' });
      if (JSON.stringify(missing) !== JSON.stringify(empty)) throw new Error('missing store differed from readable empty store');

      const bad = join(ctx.universeRoot, 'unreadable');
      mkdirSync(bad, { recursive: true });
      writeFileSync(join(bad, 'bots'), 'not a directory');
      let code: string | undefined;
      try { await recallBotNotes(bad, 'empty', { kind: 'chat' }); }
      catch (error) { code = (error as NodeJS.ErrnoException).code; }
      if (code !== 'ENOTDIR') throw new Error(`unreadable store did not report read failure: ${code}`);
      // Keep the original isolation, provenance, expiry, deletion and torn-write contract pinned.
      const previous = await original[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'original') });
      if (!previous.ok) throw new Error(`original bot memory contract: ${JSON.stringify(previous)}`);

      return { ok: true as const };
    } catch (error) {
      return { ok: false as const, reason: 'bot memory C4 contract', diff: String(error) };
    }
  },
}];
