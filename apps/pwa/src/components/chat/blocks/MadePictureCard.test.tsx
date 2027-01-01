// CHAT-EDITS-A-PICTURE — the same card while the answer is written and when the chat is opened again; every way the brain wraps the result.
import { expect, test } from 'bun:test';
import { madePictureFromOutput, PICTURE_PART_BYTES } from '../../../../../../src/works/made-picture';
import { wholeMadePicture } from '@/lib/chat-file';
import { workKind, WORKING_WORDS } from '@/lib/chat-quiet-steps';
import { pushDrawingBlock } from '@/lib/chat-runtime';
import type { ChatBlock } from '@/lib/chat-message-types';
import { restorableChatMessages } from '@/lib/session-restore';

const picture = { place: '/tmp/elanous-attachments/att-abc-0001/cup-new.jpg', by: 'Google', width: 80, height: 48 } as const, result = { picture, output: 'The new picture stands in the chat.' };

test('the new picture is read from the tool result, once, however it is wrapped; anything else is none', () => {
  for (const raw of [result, JSON.stringify(result), [{ type: 'text', text: JSON.stringify(result) }]]) expect(madePictureFromOutput('mcp__daemon__EditPicture', raw)).toEqual(picture);
  expect(madePictureFromOutput('Read', result)).toBeNull();
  expect(madePictureFromOutput('EditPicture', { error: 'No picture was made', code: 'not-connected' })).toBeNull();
  expect(madePictureFromOutput('EditPicture', { picture: { ...picture, by: 'Somebody' } })).toBeNull();
  const blocks: ChatBlock[] = [];
  pushDrawingBlock(blocks, 'one', 'EditPicture', result); pushDrawingBlock(blocks, 'one', 'EditPicture', result);
  expect(blocks).toEqual([{ kind: 'made_picture', toolId: 'one', picture }]);
});

test('a chat that is opened again shows it', () => {
  const again = restorableChatMessages([{ role: 'user', content: '컵을 파랗게' }, { role: 'tool', toolName: 'EditPicture', toolResult: JSON.stringify(result), content: '' }, { role: 'assistant', content: '다 됐어요.' }] as never, 0);
  expect(again.flatMap((message) => message.blocks ?? []).filter((block) => block.kind === 'made_picture')).toEqual([{ kind: 'made_picture', toolId: expect.any(String), picture }]);
});

test('the line of the chat says that the picture is being changed', () => {
  expect(WORKING_WORDS[workKind('EditPicture')]).toBe('Working · changing the picture');
  expect(workKind('Edit')).toBe('write');
});

test('saving fetches every part of the whole picture, and gives nothing when one is missing', async () => {
  const whole = new Uint8Array(PICTURE_PART_BYTES * 2 + 5).map((_, i) => i % 251);
  const client = (broken: number) => ({ fetchResponse: async (path: string) => {
    const n = Number(new URL(path, 'http://x').searchParams.get('made'));
    return n === broken ? new Response('', { status: 404 }) : new Response(whole.slice(n * PICTURE_PART_BYTES, (n + 1) * PICTURE_PART_BYTES), { headers: { 'content-type': 'image/png' } });
  } });
  const got = await wholeMadePicture(client(-1), 'one', picture.place);
  expect(got!.type).toBe('image/png');
  expect(Buffer.from(await got!.arrayBuffer()).equals(Buffer.from(whole))).toBe(true);
  expect(await wholeMadePicture(client(1), 'one', picture.place)).toBeNull();
});
