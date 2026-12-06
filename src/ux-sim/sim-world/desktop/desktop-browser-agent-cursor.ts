import { JSDOM } from 'jsdom';
import { browserSpacesRig } from './desktop-browser-spaces-handoff.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-BROWSER-AGENT-CURSOR',
  title: 'Agent cursor previews browser actions without exposing its content to the page',
  async run(ctx) {
    const dom = new JSDOM('<a id="link" href="/next">Read more</a><iframe></iframe><a id="below" href="/below">Below the fold</a><button id="submit">Submit quote</button><a id="moving" href="/moving">Moving link</a><input id="field" aria-label="Field">', { runScripts: 'outside-only', url: 'https://example.test/' });
    const { window } = dom;
    const { document } = window;
    const { pane, views } = browserSpacesRig(ctx.universeRoot);
    const failures: string[] = [];
    const check = (name: string, ok: boolean) => {
      ctx.recorder.event('desktop.check', { name, ok });
      if (!ok) failures.push(name);
    };
    const frame = document.querySelector('iframe')!;
    frame.contentDocument!.body.innerHTML = '<input id="quote" aria-label="Quote">';
    const link = document.querySelector('#link')!;
    const input = frame.contentDocument!.querySelector('#quote')!;
    const below = document.querySelector('#below')!;
    const submit = document.querySelector('#submit')!;
    const moving = document.querySelector('#moving')!;
    const field = document.querySelector('#field')!;
    let scrolled = false;
    const locate = (node: Element, x: number, y: number) => {
      node.getBoundingClientRect = () => new window.DOMRect(x, node === below && !scrolled ? -500 : y, 20, 20);
      node.scrollIntoView = () => { if (node === below) scrolled = true; };
    };
    locate(frame, 160, 80);
    locate(link, 40, 60);
    locate(input, 20, 30);
    locate(below, 90, 150);
    locate(submit, 100, 130);
    locate(moving, 300, 200);
    locate(field, 320, 240);
    const hosts = () => [...document.documentElement.children].filter((n) => n.getAttribute('aria-hidden') === 'true' && n.isConnected).length;

    let shadow: ShadowRoot | undefined;
    const attach = window.Element.prototype.attachShadow;
    window.Element.prototype.attachShadow = function (options) {
      shadow = attach.call(this, options);
      return shadow;
    };
    try {
      pane.show(false);
      const human = views[1]!;
      let humanCommands = 0;
      human.debugger.sendCommand = async () => { humanCommands++; return {}; };
      await pane.agentAction('open', { url: 'https://example.test/' });
      const agent = views[2]!;
      const fallback = agent.debugger.sendCommand;
      const mouse: Array<Record<string, unknown>> = [];
      let failInjection = false;
      let injections = 0;
      let scrolledAtPreview: boolean | undefined;
      /** Runs once right after the next overlay is drawn — the page changing while the person looks at the preview. */
      let duringPreview: (() => void) | undefined;
      const inserted: string[] = [];
      agent.debugger.sendCommand = async (method, params) => {
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
        if (method === 'Page.createIsolatedWorld') return { executionContextId: 42 };
        if (method === 'Input.dispatchMouseEvent') {
          mouse.push(params ?? {});
          return {};
        }
        if (method === 'Input.insertText') {
          inserted.push(String(params?.text));
          return {};
        }
        const expression = String(params?.expression);
        if (method !== 'Runtime.evaluate' || expression.includes('input[type=password]')) return fallback(method, params);
        if (expression.includes('attachShadow')) {
          check('overlay injection uses the isolated world', params?.contextId === 42);
          if (failInjection) return { exceptionDetails: {} };
          injections++;
          scrolledAtPreview = scrolled;
          const value = window.eval(expression);
          const change = duringPreview;
          duringPreview = undefined;
          change?.();
          return { result: { value } };
        }
        return { result: { value: window.eval(expression) } };
      };
      const snapshots = [
        { action: 'click', selector: '#link', label: 'Read more', x: 50, y: 70 },
        { action: 'type', selector: '#quote', label: 'Quote', x: 190, y: 120 },
        // Off-screen (y = -490): the preview holds on the visible edge before the page moves.
        { action: 'scroll', selector: '#below', label: 'Below the fold', x: 100, y: 12 },
      ] as const;
      for (const { action, selector, label, x, y } of snapshots) {
        const out = await pane.agentAction(action, { selector, text: 'Example' });
        const cursor = shadow?.firstElementChild as HTMLElement | undefined;
        check(`${action} cursor at target center`, !!cursor && Math.abs(parseFloat(cursor.style.left) - x) <= 4 && Math.abs(parseFloat(cursor.style.top) - y) <= 4);
        check(`${action} bubble and outcome`, cursor?.firstElementChild?.textContent === `${action} · ${label}` && out.cursor === 'cursor_shown');
        check(`${action} page cannot read cursor`, document.querySelectorAll('div div').length === 0 && shadow?.host.shadowRoot === null && !document.documentElement.textContent?.includes(`${action} · ${label}`));
      }
      check('scroll previews before the page moves, then scrolls', scrolledAtPreview === false && scrolled);
      check('the click used the same coordinates as the preview', mouse.at(-1)?.x === 50 && mouse.at(-1)?.y === 70);
      const priorInput = mouse.length;
      const paused = await pane.agentAction('click', { selector: '#submit' });
      check('submission pauses and raises a card before input', mouse.length === priorInput && !!paused.confirmation && shadow?.firstElementChild?.firstChild?.textContent === 'Ⅱ');
      // Edge · irreversible: the stop marker waits for the person past the normal dwell.
      await new Promise((resolve) => setTimeout(resolve, 1300));
      check('irreversible stop marker stays until the person acts (no timer)', shadow?.host.isConnected === true && shadow?.firstElementChild?.firstChild?.textContent === 'Ⅱ');

      // Edge · cancelled: the target moves while previewed → refused, preview gone, no input.
      duringPreview = () => locate(moving, 600, 400);
      const beforeCancel = mouse.length;
      const cancelled = await pane.agentAction('click', { selector: '#moving' }).then(() => 'ran', (err: Error) => err.message);
      check('a cancelled action takes its preview down', /target changed/.test(cancelled) && shadow?.host.isConnected === false && mouse.length === beforeCancel);

      // Edge · navigation mid-action: the page changes under the preview → refused, preview gone.
      duringPreview = () => dom.reconfigure({ url: 'https://example.test/elsewhere' });
      const navigated = await pane.agentAction('click', { selector: '#link' }).then(() => 'ran', (err: Error) => err.message);
      check('navigation during the preview refuses and clears', /target changed/.test(navigated) && shadow?.host.isConnected === false && mouse.length === beforeCancel);
      dom.reconfigure({ url: 'https://example.test/' });

      // Edge · type target swapped after the preview → refused before any text goes in.
      duringPreview = () => { field.setAttribute('aria-label', 'Card number'); };
      const swapped = await pane.agentAction('type', { selector: '#field', text: 'secret' }).then(() => 'ran', (err: Error) => err.message);
      check('a swapped text field is refused before typing', /target changed before typing/.test(swapped) && !inserted.includes('secret') && shadow?.host.isConnected === false);
      field.setAttribute('aria-label', 'Field');

      // Edge · look-alike: the field is re-rendered as an identical copy in the same place → still refused.
      let twin: Element | undefined;
      duringPreview = () => {
        twin = field.cloneNode(true) as Element;
        locate(twin, 320, 240);
        field.replaceWith(twin);
      };
      const lookalike = await pane.agentAction('type', { selector: '#field', text: 'twin' }).then(() => 'ran', (err: Error) => err.message);
      check('an identical replacement field is refused before typing', /target changed before typing/.test(lookalike) && !inserted.includes('twin'));
      twin?.replaceWith(field);

      // Edge · rapid consecutive actions: each preview replaces the last — one marker on the page at a time.
      await pane.agentAction('click', { selector: '#link' });
      await pane.agentAction('type', { selector: '#field', text: 'a' });
      await pane.agentAction('click', { selector: '#link' });
      check('rapid actions leave exactly one preview', hosts() === 1);
      const [first, second] = await Promise.all([
        pane.agentAction('click', { selector: '#link' }),
        pane.agentAction('click', { selector: '#link' }),
      ]);
      ctx.recorder.event('desktop.overlap', { hosts: hosts(), first: first.cursor, second: second.cursor });
      // The later preview supersedes the earlier one; the overlay is best-effort, so both actions still complete.
      check('overlapping actions leave at most one preview', hosts() <= 1 && (first.cursor === 'cursor_shown' || second.cursor === 'cursor_shown') && first.clicked === '#link' && second.clicked === '#link');

      // Edge · hidden tab: the person's tab is in front — no overlay is drawn, no cursor field, the action still runs.
      (pane as unknown as { reveal(space: string): void }).reveal('human');
      const injectedBefore = injections;
      const beforeHidden = mouse.length;
      const hidden = await pane.agentAction('click', { selector: '#link' });
      check('hidden agent tab draws no preview and records no cursor', injections === injectedBefore && hidden.cursor === undefined && mouse.length > beforeHidden && hosts() === 0);
      (pane as unknown as { reveal(space: string): void }).reveal('agent');
      failInjection = true;
      const recovered = await pane.agentAction('click', { selector: '#link' });
      check('injection failure leaves the action operational', recovered.cursor === 'cursor_failed' && mouse.length > priorInput);
      await pane.agentAction('handoff', {});
      check('handoff removes the cursor', shadow?.host.isConnected === false);
      check('cursor commands never reached the human tab', humanCommands === 0);
    } finally {
      pane.hide();
      window.close();
    }
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
