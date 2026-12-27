import { JSDOM } from 'jsdom';
import { snapshotAction, type Cdp } from '../../../browser-shared/browser-agent-actions.js';
import { formAnnotation } from '../../../browser-shared/browser-form.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const owner = '<form id="order" toolname="order" tooldescription="Place order">';
const cases = [
  {
    id: 'BROWSER-WEBMCP-DECLARATIVE-FORM',
    title: 'Declared parameter bypasses the misleading password label',
    html: owner + '<input name="sku" toolparamdescription="Product code"></form>',
    expected: 'webmcp="order" param="sku" hint="Product code" description="Place order"',
  },
  {
    id: 'BROWSER-WEBMCP-EXTERNAL-OWNER',
    title: 'An external form owner takes precedence over conflicting autocomplete',
    html: owner + '</form><input form="order" name="item" autocomplete="username">',
    expected: 'webmcp="order" param="item" description="Place order"',
  },
  {
    id: 'BROWSER-WEBMCP-MULTILINE',
    title: 'A named control cannot shadow the reader or inject another snapshot line',
    html: owner + '<input name="getAttribute" toolparamdescription="Size&#10;&quot;large&quot;"></form>',
    expected: 'webmcp="order" param="getAttribute" hint="Size \\"large\\"" description="Place order"',
  },
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(({ id, title, html, expected }) => ({
  id, title,
  async run(ctx) {
    const dom = new JSDOM(html, { runScripts: 'outside-only' });
    try {
      const field = dom.window.document.querySelector('input')!;
      field.value = 'private-canary';
      const nodeId = String(ctx.seed);
      let heuristicCalls = 0;
      const cdp: Cdp = async (method, params) => {
        if (method === 'DOM.getDocument') return { root: { nodeId: 1, backendNodeId: 1 } };
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', url: 'https://example.invalid/', loaderId: '1' } } };
        if (method === 'Accessibility.getFullAXTree') return { nodes: [{
          nodeId, backendDOMNodeId: 1, role: { value: 'textbox' }, name: { value: 'Password' },
        }] };
        if (method === 'DOM.resolveNode') return { object: { objectId: 'field' } };
        if (method === 'Runtime.callFunctionOn') {
          const read = dom.window.eval('(' + params!.functionDeclaration + ')');
          if (typeof read !== 'function') throw new Error('Invalid field reader');
          return { result: { value: read.call(field) } };
        }
        return {};
      };
      const probe = () => formAnnotation(cdp, 1, nodeId, 'Password', () => {
        heuristicCalls++;
        return 'current-password';
      });
      const prefix = `[ref=${nodeId} ${expected}] `;
      const annotation = await probe();
      const { snapshot } = await snapshotAction(cdp, { snapshotMaxLines: 1, snapshotLineChars: 256 });
      const snapshotRef = /^\[(e\d+)\] /.exec(snapshot)?.[1];
      ctx.recorder.event('webmcp-form', { heuristicCalls });
      if (heuristicCalls || annotation !== prefix || !snapshotRef || snapshot !== `[${snapshotRef}] [ref=${snapshotRef} ${expected}] textbox "Password"`) {
        return simWorldFailure(`Expected declared metadata and zero heuristic calls, observed ${heuristicCalls} calls`);
      }
      // Removing a required attribute must restore classification on the same node.
      field.form!.setAttribute('tooldescription', '  ');
      const fallback = await probe();
      if (Number(heuristicCalls) !== 1 || fallback !== `[ref=${nodeId} field=current-password] `) {
        return simWorldFailure('Incomplete declaration did not restore the fallback');
      }
      return { ok: true };
    } finally {
      dom.window.close();
    }
  },
}));
