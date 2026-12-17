import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './design-live-preview-link.js';

test('registered scene brings linked local previews up and refuses everything else', async () => {
  const root = join(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/desktop/design-live-preview-link.yaml'), 'utf8')).toContain('id: DESIGN-LIVE-PREVIEW-LINK');
  const home = mkdtempSync(join(tmpdir(), 'design-live-preview-'));
  const checks: Array<{ name: string; pass: boolean }> = [];
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: home, recorder: { event: (_: string, data: { name: string; pass: boolean }) => checks.push(data) } } as never);
    expect(checks).toEqual([
      { name: 'linked layer opens its local preview in a new person tab', pass: true },
      { name: 'the same selection re-sent does not move the person', pass: true },
      { name: 'another element on the same page selects the open tab', pass: true },
      { name: 'non-preview addresses are refused: no tab, a note', pass: true },
      { name: 'preview rule: loopback · private networks · named hosts, nothing else', pass: true },
      { name: 'a category switched off in the policy is not a preview', pass: true },
      { name: 'a private-network preview opens through the real pane', pass: true },
      { name: 'the same page with or without its trailing slash selects the open tab, no new tab', pass: true },
      { name: 'two hash routes are two tabs; the second route is shown', pass: true },
      { name: 'going back to a route selects its own tab', pass: true },
      { name: 'a public page already shown is refused with a note, the view stays', pass: true },
      { name: 'unreadable policy refuses', pass: true },
      { name: 'closed browser: nothing opens', pass: true },
    ]);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(home, { recursive: true, force: true }); }
});
