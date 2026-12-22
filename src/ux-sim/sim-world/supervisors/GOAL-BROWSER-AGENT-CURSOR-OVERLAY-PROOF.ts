import desktopPolicy from '../../../../graphs/policies/desktop-browser.yaml';
import { cursorPage } from '../desktop/desktop-browser-agent-cursor-elans.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-AGENT-CURSOR-OVERLAY-PROOF',
  title: 'Browser action frames contain the cursor trajectory and step bubble',
  async run(ctx) {
    const p = await cursorPage(ctx, '<a id="a" href="/a">First</a><a id="b" href="/b">Second</a>', {
      '#a': [40, 60], '#b': [200, 160],
    });
    const frames: Array<{ points: string | null; bubble: string | null }> = [];
    const failures: string[] = [];
    const check = (name: string, ok: boolean) => { if (!ok) failures.push(name); };
    const capture = () => {
      const root = p.marker()?.getRootNode() as ShadowRoot | undefined;
      const frame = {
        points: root?.querySelector('polyline')?.getAttribute('points') ?? null,
        bubble: p.bubble()?.textContent ?? null,
      };
      frames.push(frame);
      ctx.recorder.event('browser.cursor.frame', frame);
      return frame;
    };
    try {
      await p.act('click', { selector: '#a' });
      capture();
      await p.act('click', { selector: '#b' });
      const second = capture();
      check('recorded trajectory and bubble', second.points === '50,70 210,170' && second.bubble === 'click · Second');
      check('actual input uses the rendered endpoint', p.mouse.at(-1)?.x === 210 && p.mouse.at(-1)?.y === 170);
      check('receipt reports the shown overlay', (p.receipts().at(-1)?.out as { result?: { cursor?: string } })?.result?.cursor === 'cursor_shown');
      const limit = Math.max(2, Math.min(64, Math.floor(Number(desktopPolicy.spaces.cursor.trail_points) || 2)));
      for (let i = 0; i < limit; i++) await p.act('click', { selector: i % 2 ? '#b' : '#a' });
      check('trajectory stays bounded', capture().points?.split(' ').length === limit);
      await p.act('click', { selector: '#a', cursorMember: 'another-driver' });
      check('driver change resets trajectory', capture().points === '50,70');
      // Let receipt cleanup run first: handoff must still clear history after the marker has gone.
      await new Promise(resolve => setTimeout(resolve, desktopPolicy.spaces.cursor.clear_after_receipt_ms + 50));
      p.pane.hide();
      await new Promise(resolve => setTimeout(resolve, 0));
      check('handoff clears retained history', p.window.eval('globalThis.elanousCursorTrail') === undefined);
      check('handoff removes the visible overlay', p.hosts() === 0);
      check('frame sequence starts with the first step', frames[0]?.points === '50,70' && frames[0]?.bubble === 'click · First');
      // proc-lifecycle edges are n/a: this change creates no process, descriptor or reaper.
      return failures.length ? simWorldFailure(failures.join('; ')) : { ok: true };
    } finally { p.close(); }
  },
}];
