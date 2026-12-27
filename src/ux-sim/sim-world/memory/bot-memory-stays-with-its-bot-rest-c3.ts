import { join } from 'node:path';
import { saveBotNote, recallBotNotes, forgetBotNote, forgetBotConnection } from '../../../bot-memory/recall.js';
import { simWorldScenarios as original } from './bot-memory-stays-with-its-bot.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BOT-MEMORY-STAYS-WITH-ITS-BOT-REST-C3',
  title: 'Forgotten bot notes stay absent after restart and reconnection',
  async run(ctx) {
    try {
      const pinned = await original[0]!.run(ctx);
      if (!pinned.ok) return pinned;
      const root = join(ctx.universeRoot, `c3-${ctx.seed}`);
      await saveBotNote(root, 'a', { id: 'removed', text: 'removed detail', source: 'chat' });
      await saveBotNote(root, 'a', { id: 'ended', text: 'ended detail', source: 'chat', endsAt: '2000-01-01T00:00:00Z' });
      await saveBotNote(root, 'a', { id: 'cut', text: 'old connection detail', source: 'connection:calendar' });
      await saveBotNote(root, 'a', { id: 'kept', text: 'kept detail', source: 'chat' });
      await saveBotNote(root, 'b', { id: 'cut', text: 'other bot detail', source: 'chat' });
      if (await forgetBotNote(root, 'a', 'removed') !== 1) throw new Error('remove failed');
      if (await forgetBotConnection(root, 'a', 'calendar') !== 1) throw new Error('cut failed');
      // A new note from the same connection represents fresh data after reconnecting;
      // it must not bring back the deleted connection note.
      await saveBotNote(root, 'a', { id: 'new', text: 'new connection detail', source: 'connection:calendar' });
      const ids = (await recallBotNotes(root, 'a', { kind: 'chat' })).notes.map(n => n.id).sort().join(',');
      if (ids !== 'kept,new') throw new Error(`reload: ${ids}`);
      const earlier = (await recallBotNotes(root, 'a', { kind: 'chat' }, new Date('1999-01-01T00:00:00Z'))).notes.map(n => n.id).sort().join(',');
      if (earlier !== 'kept,new') throw new Error(`expiry reversed by clock rollback: ${earlier}`);
      const other = (await recallBotNotes(root, 'b', { kind: 'chat' })).notes.map(n => n.id).join(',');
      if (other !== 'cut') throw new Error(`bot isolation: ${other}`);
      const modulePath = new URL('../../../bot-memory/recall.ts', import.meta.url).href;
      const script = `import { recallBotNotes } from ${JSON.stringify(modulePath)}; const r = await recallBotNotes(${JSON.stringify(root)}, 'a', {kind:'chat'}, new Date('1999-01-01T00:00:00Z')); console.log(JSON.stringify(r.notes.map(n => n.id).sort()));`;
      const child = Bun.spawn([process.execPath, '-e', script], { stdout: 'pipe', stderr: 'pipe' });
      const [out, err, rc] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      if (rc !== 0) throw new Error(`restart failed: ${err}`);
      if (out.trim() !== '["kept","new"]') throw new Error(`restart: ${out}`);
      ctx.recorder.event('bot-memory-c3', { reload: ids, restart: out.trim(), other });
      return { ok: true as const };
    } catch (error) {
      return { ok: false as const, reason: 'bot memory removal, expiry or connection cut', diff: String(error) };
    }
  },
}];
