// ROOMS-DESIGN-BESIDE — a design shared into a room opens beside the talk: the same drawing board, the same document. The talk stays, a change is
// kept in the document, and one press goes back. Real page, real program; only the brain is scripted.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { onTheRoomsPage } from './support/room-page.js';
import { startRoomBrain } from './support/room-brain.js';

async function play(root: string): Promise<Record<string, unknown>> {
  const brain = startRoomBrain(() => ({ say: 'The poster is calm.' }));
  const drawings = join(root, 'drawings');
  mkdirSync(drawings, { recursive: true });
  assert.equal(Bun.spawnSync(['git', 'init', '-q', drawings]).exitCode, 0, 'the folder of the drawings');
  try {
    return await onTheRoomsPage(root, brain.baseUrl, [['sea', 'Sea · coach', 'You are Sea.']], async ({ document, all, text, until, press, button, write, say, call }) => {
      await press(await until(() => button('Create a room'), 'the first room'));
      await write(await until(() => document.querySelector<HTMLInputElement>('[aria-label="Room name"]'), 'the name of the room'), 'Spring show');
      await press(button('Create room')!);
      await press(await until(() => { const r = all('[data-el=room-invite-row]').find((x) => x.textContent!.includes('Sea')); return r && button('Invite', r); }, 'the bot to invite'));
      await until(() => document.querySelector('[data-el=room-goes-to]')?.textContent?.includes('Sea'), 'the bot is in the room');
      await press(button('Close')!);

      // 1. A design of the Design page, shared into the room the way its «Send to a chat or a room» does it.
      const { board } = await call<{ board: { id: string } }>('/v1/design/boards', { title: 'Spring poster' });
      const { rooms } = await call<{ rooms: { id: string }[] }>('/v1/rooms');
      await call(`/v1/rooms/${rooms[0]!.id}/messages`, { body: 'Look at this', shared: [{ kind: 'design', title: 'Spring poster', href: `/design/studio?board=${board.id}` }] });
      const open = await until(() => document.querySelector<HTMLElement>('[data-el="shared.card"][data-kind=design] [data-el="shared.open"]'), 'the design stands in the talk');
      assert.equal(open.tagName, 'BUTTON', 'it opens here and does not leave the room');

      // 2. It opens beside the talk; the talk is still there and works.
      await press(open);
      const beside = await until(() => document.querySelector<HTMLElement>('[data-el=room-beside]'), 'a place beside the talk');
      await until(() => beside.querySelector('[data-el="design.studio"]'), 'the drawing board of Design');
      assert.ok(beside.textContent!.includes('Spring poster'), 'it is that document');
      await say('Is it calm?');
      await until(() => text().includes('The poster is calm.'), 'the talk goes on beside it');
      assert.ok(beside.isConnected, 'and the design stays open');

      // 3. A change here is a change of the document itself.
      await press(button('Add a frame', beside)!);
      await press(await until(() => beside.querySelector<HTMLElement>('[data-el="design.studio.screen"][data-screen-id]'), 'the sizes of a frame'));
      await until(() => beside.querySelector('[data-el="design.studio.frame"]'), 'the frame is drawn');
      for (const end = Date.now() + 15_000; ;) {
        const kept = await call<{ board: { frames: unknown[] } }>(`/v1/design/boards/${board.id}`);
        if (kept.board.frames.length === 1) break;
        assert.ok(Date.now() < end, 'the document has the new frame');
        await Bun.sleep(100);
      }

      // 4. One press goes back to the whole room.
      await press(button('Back to the room', beside)!);
      await until(() => !document.querySelector('[data-el=room-beside]'), 'the room has its place again');
      assert.ok(document.querySelector('[data-el="shared.card"]') && document.querySelector('textarea'), 'with the talk as it was');
      return { turns: brain.asks.length };
    }, undefined, { harness: { defaultRepo: drawings } });
  } finally { brain.stop(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ROOMS-DESIGN-BESIDE',
  title: 'A design shared into a room opens beside the talk',
  async run(ctx) {
    try { ctx.recorder.event('rooms.design-beside', await play(ctx.universeRoot)); return { ok: true }; } catch (error) {
      return simWorldFailure(String(error).replace(/\s+/gu, ' ').slice(0, 1_500), String(error));
    }
  },
}];
