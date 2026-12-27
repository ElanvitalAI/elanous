import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { recallBotNotes, saveBotNote } from '../../../bot-memory/recall.js';
import { simWorldScenarios as prior } from './bot-memory-stays-with-its-bot.js';
import { simWorldScenarios as original } from './bot-memory-stays-with-its-bot.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import type { SimWorldScenario as MainSimWorldScenario } from '../types.js';

const mainScenario: MainSimWorldScenario = {
  id: 'BOT-MEMORY-STAYS-WITH-ITS-BOT-REST-E1',
  title: 'Two bot turns preserve both notes',
  async run(ctx) {
    const root = join(ctx.universeRoot, `concurrent-${ctx.seed}`);
    const barrier = join(root, 'barrier');
    mkdirSync(barrier, { recursive: true });
    const modulePath = fileURLToPath(new URL('../../../bot-memory/recall.ts', import.meta.url));
    const script = `
      import { existsSync, writeFileSync } from 'node:fs';
      import { join } from 'node:path';
      import { saveBotNote } from ${JSON.stringify(modulePath)};
      const [root, barrier, id] = process.argv.slice(1);
      writeFileSync(join(barrier, id), 'ready');
      const deadline = Date.now() + 10000;
      while (!existsSync(join(barrier, 'go'))) {
        if (Date.now() > deadline) throw new Error('barrier timeout');
        await Bun.sleep(5);
      }
      await saveBotNote(root, 'a', { id, text: 'note ' + id, source: 'chat' });
    `;
    const children = ['one', 'two'].map(id => Bun.spawn([process.execPath, '-e', script, root, barrier, id], { stdout: 'ignore', stderr: 'pipe' }));
    try {
      const deadline = Date.now() + 10000;
      while (!existsSync(join(barrier, 'one')) || !existsSync(join(barrier, 'two'))) {
        if (Date.now() > deadline || children.some(child => child.exitCode !== null)) throw new Error('writers did not reach barrier');
        await Bun.sleep(5);
      }
      writeFileSync(join(barrier, 'go'), 'go');
      const codes = await Promise.race([
        Promise.all(children.map(child => child.exited)),
        Bun.sleep(10000).then(() => { throw new Error('writer timeout'); }),
      ]);
      if (codes.join(',') !== '0,0') throw new Error(`writer failed: ${codes.join(',')}`);
      const notes = await recallBotNotes(root, 'a', { kind: 'chat' });
      if (notes.notes.map(n => `${n.id}:${n.text}`).sort().join(',') !== 'one:note one,two:note two') throw new Error('both notes must be kept exactly once');
      if (readdirSync(join(root, 'bots', 'a')).sort().join(',') !== 'one.json,two.json') throw new Error('each note must have exactly one file');
      const priorRoot = join(ctx.universeRoot, `prior-${ctx.seed}`);
      mkdirSync(priorRoot, { recursive: true });
      const prior = await original[0]!.run({ ...ctx, universeRoot: priorRoot });
      if (!prior.ok) throw new Error(`original bot memory contract failed: ${JSON.stringify(prior)}`);
      return { ok: true as const };
    } catch (error) {
      return { ok: false as const, reason: 'concurrent bot memory contract', diff: String(error) };
    } finally {
      for (const child of children) if (child.exitCode === null) child.kill();
      await Promise.all(children.map(child => child.exited));
    }
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BOT-MEMORY-STAYS-WITH-ITS-BOT-REST-E1',
  title: 'Concurrent turns retain each bot note once',
  async run(ctx) {
    const mainResult = await mainScenario.run(ctx);
    if (!mainResult.ok) return mainResult;
    const root = join(ctx.universeRoot, 'concurrent');
    mkdirSync(root, { recursive: true });
    const priorResult = await prior[0]!.run(ctx);
    if (!priorResult.ok) return simWorldFailure('prior bot memory contract', JSON.stringify(priorResult));
    await saveBotNote(root, 'other', { id: 'other', text: 'other bot note', source: 'chat' });
    // Two independent processes wait at the same gate before entering the real save door.
    const script = `
      import { existsSync, writeFileSync } from 'node:fs';
      import { join } from 'node:path';
      import { saveBotNote } from ${JSON.stringify(resolve('src/bot-memory/recall.ts'))};
      const [root, id, text] = process.argv.slice(1);
      writeFileSync(join(root, id + '.ready'), 'ready');
      while (!existsSync(join(root, 'go'))) await Bun.sleep(2);
      await saveBotNote(root, 'bot', { id, text, source: 'chat' });
    `;
    const children = [
      Bun.spawn([process.execPath, '-e', script, root, 'first', 'first turn note'], { stdout: 'pipe', stderr: 'pipe' }),
      Bun.spawn([process.execPath, '-e', script, root, 'second', 'second turn note'], { stdout: 'pipe', stderr: 'pipe' }),
    ];
    try {
      const deadline = Date.now() + 10000;
      while (!existsSync(join(root, 'first.ready')) || !existsSync(join(root, 'second.ready'))) {
        if (Date.now() >= deadline) throw new Error('writers did not reach the gate');
        await Bun.sleep(5);
      }
      writeFileSync(join(root, 'go'), 'go');
      const exits = await Promise.race([
        Promise.all(children.map(child => child.exited)),
        Bun.sleep(10000).then(() => { throw new Error('writers timed out'); }),
      ]);
      if (exits.join(',') !== '0,0') throw new Error(`writer exit codes: ${exits.join(',')}`);
      const result = await recallBotNotes(root, 'bot', { kind: 'chat' });
      const actual = result.notes.map(n => [n.id, n.text]);
      ctx.recorder.event('concurrent-notes', { actual, omitted: result.omitted });
      if (JSON.stringify(actual) !== JSON.stringify([['first', 'first turn note'], ['second', 'second turn note']]) || result.omitted.count !== 0) {
        throw new Error(`concurrent notes differ: ${JSON.stringify(result)}`);
      }
      const other = await recallBotNotes(root, 'other', { kind: 'chat' });
      if (JSON.stringify(other.notes.map(n => [n.id, n.text])) !== JSON.stringify([['other', 'other bot note']])) throw new Error('other bot memory changed');
      return { ok: true };
    } catch (error) {
      return simWorldFailure('concurrent bot memory', String(error));
    } finally {
      for (const child of children) if (child.exitCode === null) child.kill();
      await Promise.all(children.map(child => child.exited));
    }
  },
}];
