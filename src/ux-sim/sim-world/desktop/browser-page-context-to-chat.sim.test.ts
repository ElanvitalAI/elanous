import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './browser-page-context-to-chat.js';

test('registered scene drives the real «Send Page to Chat» and its refusals', async () => {
  const root = join(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/desktop/browser-page-context-to-chat.yaml'), 'utf8')).toContain('id: BROWSER-PAGE-CONTEXT-TO-CHAT-DESKTOP');
  const home = mkdtempSync(join(tmpdir(), 'browser-page-context-'));
  const checks: Array<{ name: string; pass: boolean }> = [];
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: home, recorder: { event: (_: string, data: { name: string; pass: boolean }) => checks.push(data) } } as never);
    expect(checks).toEqual([
      { name: 'menu offers Send Page to Chat on the person\'s web page', pass: true },
      { name: 'opening the page and menu sends nothing before the click', pass: true },
      { name: 'one chip: title · origin · selection · outline · landmarks', pass: true },
      { name: 'the chat accepts it as one attachment chip', pass: true },
      { name: 'password selection sends nothing', pass: true },
      { name: 'secrets in selection and URL never reach the chip', pass: true },
      { name: 'a token cut by the title, heading or selection bound never leaks a prefix', pass: true },
      { name: 'long selection is bounded', pass: true },
      { name: 'whole chip stops at 1000 characters plus ellipsis', pass: true },
      { name: 'navigation during the read cancels the send', pass: true },
      { name: 'navigation with a selection is stale, not a password alarm', pass: true },
      { name: 'malformed page answer sends nothing', pass: true },
      { name: 'no chat or a failing chat: a note, no text append', pass: true },
      { name: 'window gone: nothing sent', pass: true },
      { name: 'agent tab is refused', pass: true },
    ]);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(home, { recursive: true, force: true }); }
});
