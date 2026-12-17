import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './browser-playtest-bug-card.js';

test('registered scene files reproduced bugs only, replays recipes after the fix and keeps the scope closed', async () => {
  const root = join(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/desktop/browser-playtest-bug-card.yaml'), 'utf8')).toContain('id: BROWSER-PLAYTEST-BUG-CARD');
  const home = mkdtempSync(join(tmpdir(), 'browser-playtest-'));
  const checks: Array<{ name: string; pass: boolean }> = [];
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: home, recorder: { event: (_: string, data: { name: string; pass: boolean }) => checks.push(data) } } as never);
    expect(checks).toEqual([
      { name: 'two reproduced bugs are filed open, the invented one is unreproducible', pass: true },
      { name: 'the cart card records what the replay saw', pass: true },
      { name: 'the link card records the 404', pass: true },
      { name: 'every replay starts from a fresh session', pass: true },
      { name: 'saved cards load back as the same recipes', pass: true },
      { name: 'a recipe whose steps changed after filing is refused', pass: true },
      { name: 'after the fix both bugs re-check as fixed', pass: true },
      { name: 'a bug that comes back stays open', pass: true },
      { name: 'foreign, credentialed and mid-run foreign runs are refused; an over-cap run is a «상한 도달» card; all untouched', pass: true },
      { name: 'a click that leaves the allowed origins is refused at that step, nothing after it runs', pass: true },
      { name: 'a typed value that reads as a credential is refused untouched', pass: true },
      { name: 'the card keeps no query, fragment or secret of the page', pass: true },
      { name: 'open URLs with a query or fragment and typing into a credential field are refused untouched', pass: true },
      { name: 'the verdict is taken from the checked view, never a later read', pass: true },
      { name: 'no secret value in the card file, the refusals or the log', pass: true },
      { name: 'a recipe filed with another key order loads back as the same card', pass: true },
      { name: 'look-alike addresses are refused untouched', pass: true },
    ]);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(home, { recursive: true, force: true }); }
});
