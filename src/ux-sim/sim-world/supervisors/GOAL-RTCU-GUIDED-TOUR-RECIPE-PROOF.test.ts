import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mountToolbar, rig, toolbarOf } from '../desktop/fake-desktop-browser.js';
import pinned from './GOAL-RTCU-GUIDED-TOUR-RECIPE-PROOF.expect.json';

// Synthetic user clicks enter the shipped HTML -> navigation bridge -> BrowserPane ->
// renderer recipe. No replacement player; removing the script or Next advance makes C1 RED.
async function scene(run: (page: Awaited<ReturnType<typeof mountToolbar>>, r: ReturnType<typeof rig>) => void) {
  const home = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'guided-tour-'));
  const r = rig(home);
  let page: Awaited<ReturnType<typeof mountToolbar>> | undefined;
  try {
    r.pane.openForPerson('about:blank');
    await Promise.resolve();
    page = await mountToolbar(r);
    run(page, r);
  } finally {
    page?.close();
    rmSync(home, { recursive: true, force: true });
  }
}

test('C1/U1: one in-app tour recipe completes and can replay; real toolbar layout expands', async () => {
  await scene(({ window }, r) => {
    const get = (id: string) => window.document.getElementById(id)!;
    const click = (id: string) => get(id).click();
    const events: string[] = [];
    get('guided-tour').addEventListener('elanous:tour', event => events.push((event as CustomEvent).detail.status));
    const height = toolbarOf(r).bounds!.height;
    click('tour');
    expect(get('guided-tour').hidden).toBe(false);
    expect(toolbarOf(r).bounds!.height).toBeGreaterThan(height);
    for (const target of pinned.targets) {
      expect(window.document.querySelector('.tour-target')?.id).toBe(target);
      expect(get('tour-message').textContent).toContain('/3');
      click('tour-next');
    }
    expect(events).toEqual(pinned.statuses);
    expect(get('guided-tour').dataset.recipe).toBe(pinned.recipe);
    expect(get('guided-tour').dataset.step).toBe(pinned.completedStep);
    expect(get('tour-message').textContent).toContain('Tour complete');
    expect(window.document.activeElement?.id).toBe('tour-stop');
    expect(window.document.querySelector('.tour-target')).toBeNull();
    click('tour');
    expect(get('guided-tour').dataset.step).toBe('0');
    expect(get('guided-tour').dataset.status).toBe('playing');
    click('tour-stop');
    expect(toolbarOf(r).bounds!.height).toBe(height);
    click('tour');
    expect(get('guided-tour').dataset.step).toBe('0');
    click('tour-stop');
    expect(events.at(-1)).toBe('cancelled');
    expect(window.document.querySelector('.tour-target')).toBeNull();
  });
});

test('missing target stops playback; Escape cancels and restart recovers', async () => {
  await scene(({ window }) => {
    const get = (id: string) => window.document.getElementById(id)!;
    const target = get('world');
    target.hidden = true;
    get('tour').click();
    get('tour-next').click();
    expect(get('guided-tour').dataset.status).toBe('blocked');
    expect(get('tour-message').textContent).toContain('unavailable');
    get('tour-next').click();
    expect(get('guided-tour').dataset.step).toBe('1');
    get('guided-tour').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(get('guided-tour').hidden).toBe(true);
    target.hidden = false;
    get('tour').click();
    expect(get('guided-tour').dataset.status).toBe('playing');
    expect(window.document.querySelector('.tour-target')?.id).toBe('addr');
  });
});
