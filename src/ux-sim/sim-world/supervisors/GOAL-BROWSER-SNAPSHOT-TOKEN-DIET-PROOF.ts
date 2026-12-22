// Synthetic CDP events enter the shipped BrowserPane.agentAction path; no browser or model is launched.
import { join } from 'node:path';
import fixture from './browser-snapshot-token-diet.fixture.json';
import type { Cdp } from '../../../browser-shared/browser-agent-actions.js';
import { rig } from '../desktop/fake-desktop-browser.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-SNAPSHOT-TOKEN-DIET-PROOF',
  title: 'Scoped snapshots preserve the task region and reduce median estimated text tokens',
  async run(ctx) {
    const { pane, views } = rig(join(ctx.universeRoot, 'snapshot-home'));
    const failures: string[] = [];
    const check = (name: string, pass: boolean) => {
      ctx.recorder.event('browser.snapshot.check', { name, pass });
      if (!pass) failures.push(name);
    };
    await pane.agentAction('open', { url: fixture.pageUrl });
    const wc = views.find(view => view.webContents.url === fixture.pageUrl)!.webContents;
    const original = wc.debugger.sendCommand;
    const rows: Array<{ links: number; before: number; after: number }> = [];
    let links = 20;
    let selected = '';
    let screenshots = 0;
    const cdp: Cdp = async (method, params) => {
      if (method === 'Page.captureScreenshot') { screenshots++; return { data: 'synthetic' }; }
      if (method === 'DOM.getDocument') return { root: { nodeId: 1 } };
      if (method === 'DOM.querySelector') {
        selected = String(params?.selector);
        if (selected === '[') throw new Error('Invalid selector');
        return { nodeId: selected === '#missing' ? 0 : 2 };
      }
      if (method === 'DOM.describeNode') return { node: { backendNodeId: selected === '#value' ? 4 : selected === '#no-ax' ? 99 : 2 } };
      if (method === 'Accessibility.getFullAXTree') {
        const navigation = fixture.nodes[1]!;
        const extra = Array.from({ length: links }, (_, i) => ({ nodeId: String(fixture.nodes.length + i + 1), parentId: navigation.nodeId,
          role: { value: 'link' }, name: { value: `Unrelated catalog category ${i}` } }));
        return { nodes: [...fixture.nodes.map(node => node === navigation ? { ...node, childIds: extra.map(child => child.nodeId) } : node), ...extra] };
      }
      return original(method, params);
    };
    Object.assign(wc.debugger, { sendCommand: cdp });
    for (links of [20, 60, 100]) {
      const before = await pane.agentAction('snapshot', {});
      const after = await pane.agentAction('snapshot', { selector: '#checkout' });
      check('scope preserves the complete task region', after.snapshot === 'region "Checkout"\n  textbox "Email"\n  button "Continue"');
      check('full-page discovery remains available', String(before.snapshot).includes('Unrelated catalog category'));
      check('no values or truncation', !JSON.stringify([before, after]).includes('CANARY') && after.truncated === false && before.truncated === false);
      check('trust label survives', after.trust === 'untrusted');
      rows.push({ links, before: Number(before.estimatedTokens), after: Number(after.estimatedTokens) });
    }
    for (const [selector, code] of [['#missing', 'not-found'], ['#no-ax', 'not-found'], ['[', 'bad-request'], ['', 'bad-request'], ['#value', 'refused']]) {
      let received = '';
      try { await pane.agentAction('snapshot', { selector }); }
      catch (error) { received = String((error as { code?: string }).code); }
      check(`selector ${selector} fails explicitly`, received === code);
    }
    check('vision remains opt-in', screenshots === 0);
    const median = (key: 'before' | 'after') => rows.map(row => row[key]).sort((a, b) => a - b)[1]!;
    const before = median('before'), after = median('after');
    check('median estimated tokens decrease', Number.isFinite(after) && after > 0 && after < before);
    ctx.recorder.event('browser.snapshot.tokens', { meter: 'estimateTokens(snapshot), text only', rows, median: { before, after } });
    return failures.length ? { ok: false, reason: failures[0]!, diff: failures.join('\n') } : { ok: true };
  },
}];
