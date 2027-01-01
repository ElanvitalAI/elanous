import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemberSiteError, PARTS_NEXT_VERSION, PARTS_NEXT_VERSION_LINE, publishMemberSite } from './member-site.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const folder = (parts: boolean): string => {
  const d = mkdtempSync(join(tmpdir(), 'site-stop-')); dirs.push(d);
  writeFileSync(join(d, 'index.html'), '<!doctype html><html><body>made-up page</body></html>');
  if (parts) writeFileSync(join(d, 'parts.json'), JSON.stringify({ schema: 'elanous-parts@1', parts: [] }));
  return d;
};
const input = (calls: string[]) => ({ configDir: mkdtempSync(join(tmpdir(), 'site-stop-cfg-')), session: 'eds_made_up_session',
  fetchImpl: (async (url: unknown) => { calls.push(String(url)); return Response.json({ number: 1 }); }) as unknown as typeof fetch });

test('a page that takes bookings is not published yet: it stops before anything is sent, with one plain line', async () => {
  const calls: string[] = [];
  const given = input(calls); dirs.push(given.configDir);
  const error = await publishMemberSite({ ...given, folder: folder(true), name: 'made-up' }).catch((e: unknown) => e);
  expect(error instanceof MemberSiteError && [error.code, error.file]).toEqual([PARTS_NEXT_VERSION, 'parts.json']);
  expect(calls).toEqual([]);
  expect(PARTS_NEXT_VERSION_LINE).toContain('예약을 받는 페이지 공개는 다음 판부터');
});

test('a page without parts is published as before', async () => {
  const calls: string[] = [];
  const given = input(calls); dirs.push(given.configDir);
  expect(await publishMemberSite({ ...given, folder: folder(false), name: 'made-up' })).toEqual({ number: 1 });
  expect(calls).toHaveLength(1);
});
