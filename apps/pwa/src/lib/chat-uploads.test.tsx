import { expect, test } from 'bun:test';
import { act, create } from 'react-test-renderer';
import { useChatUploads } from './chat-uploads';
import type { UploadAttachmentResult } from './upload-attachment';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
type Uploads = ReturnType<typeof useChatUploads>;

function setup() {
  const answers: Array<(result: UploadAttachmentResult) => void> = [], attached: string[] = [], seen: Array<[number, number]> = [];
  let uploads!: Uploads;
  function Box() { uploads = useChatUploads(() => new Promise((done) => { answers.push(done); }), (meta) => { attached.push(meta.id); }); seen.push([uploads.list.length, attached.length]); return null; }
  return { answers, attached, seen, now: () => uploads, mount: () => act(async () => { create(<Box />); }) };
}
const photo = { file: new Blob(['x'], { type: 'image/png' }), filename: 'p.png' };
const ok = (id: string): UploadAttachmentResult => ({ ok: true, meta: { id, filename: photo.filename, mediaType: photo.file.type, size: photo.file.size, downloadUrl: '' } });

test('the list is empty only when the file is attached', async () => {
  const s = setup(); await s.mount();
  await act(async () => { s.now().start([photo, photo]); });
  expect(s.now().list.map((entry) => entry.state)).toEqual(['going', 'going']);
  await act(async () => { s.answers[1]!(ok('b')); });
  expect([s.now().list.length, s.attached]).toEqual([1, ['b']]);
  await act(async () => { s.answers[0]!(ok('a')); });
  expect([s.now().list.length, s.attached]).toEqual([0, ['b', 'a']]);
  expect(s.seen.slice(1).filter(([open, done]) => open === 0 && done < 2)).toEqual([]);
});
test('a failed one stays and says so; once more sends it again; taken away, its late answer attaches nothing', async () => {
  const s = setup(); await s.mount();
  await act(async () => { s.now().start([photo]); });
  await act(async () => { s.answers[0]!({ ok: false, status: 0, reason: 'offline' }); });
  expect(s.now().list.map((entry) => [entry.state, entry.why])).toEqual([['failed', 'offline']]);
  await act(async () => { s.now().again(); });
  expect(s.now().list[0]!.state).toBe('going');
  await act(async () => { s.now().drop('all'); s.answers[1]!(ok('late')); });
  expect([s.now().list.length, s.attached]).toEqual([0, []]);
});
