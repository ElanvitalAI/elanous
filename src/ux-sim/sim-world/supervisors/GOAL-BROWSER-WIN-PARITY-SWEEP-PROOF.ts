import { strict as assert } from 'node:assert';
import { Command } from 'commander';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerDesktopVerbs } from '../../../cli/browser-door.js';
import { DESKTOP_BROWSER_TOOL_NAMES } from '../../../tool-runtime/desktop-browser-catalog.js';
import type { SimWorldScenario } from '../types.js';

export async function proveBrowserParity(root: string, edge?: 'host-loss' | 'missing-success') {
  const host = 'synthetic-windows';
  const site = 'https://parity.invalid';
  const pinned = [
    { verb: 'fill_form', args: { profile: 'synthetic-profile', proposals: [
      { id: '2', field: 'contact.phone' },
      { id: 'contact.phone', field: 'contact.phone' },
    ] } },
    { verb: 'open', args: { url: site } },
    { verb: 'steps', args: { steps: [{ verb: 'open', args: { url: site } }, { verb: 'read', args: { selectors: { title: 'h1' } } }] } },
    ...['close_tab', 'back', 'forward', 'reload', 'tabs', 'downloads'].map(verb => ({ verb, args: {} })),
    ...['state', 'snapshot', 'screenshot', 'print_pdf'].map(verb => ({ verb, args: {} })),
    { verb: 'recipe', args: { recipe: '{}', runId: 'synthetic-run', actorId: 'synthetic-actor' } },
    { verb: 'credential_recipe', args: { name: 'synthetic-recipe' } },
    { verb: 'click', args: { selector: '#button' } },
    { verb: 'drag', args: { position: { x: 10, y: 20 }, to: { x: 30, y: 40 } } },
    { verb: 'press_key', args: { key: 'Tab' } },
    { verb: 'hover', args: { selector: '#button' } },
    { verb: 'select_option', args: { selector: '#choice', value: 'one' } },
    { verb: 'upload', args: { selector: '#file', path: '/synthetic/document.txt' } },
    { verb: 'wait', args: { selector: '#ready' } },
    { verb: 'type', args: { selector: '#text', text: 'synthetic' } },
    { verb: 'scroll', args: { selector: '#footer' } },
    { verb: 'evaluate', args: { expression: 'document.title' } },
    ...['pick', 'handoff', 'takeover', 'fill_credential'].map(verb => ({ verb, args: {} })),
    { verb: 'capture_secret', args: { secretRef: 'synthetic-handle', selector: '#secret' } },
    { verb: 'import_session', args: { list: true } },
    { verb: 'fill_otp', args: {} },
    { verb: 'oauth', args: { url: site, callbackHosts: ['parity.invalid'], autoHosts: [] } },
  ];
  const verbs = DESKTOP_BROWSER_TOOL_NAMES.map(name => name.slice('desktop_browser_'.length));
  const cases = verbs.map(verb => {
    const fixture = pinned.find(row => row.verb === verb);
    assert(fixture, `Pin valid CLI arguments for catalog verb: ${verb}`);
    return fixture;
  });
  assert.equal(pinned.length, cases.length, 'Remove retired or duplicate fixtures');
  const file = join(root, 'parity-cases.json');
  writeFileSync(file, JSON.stringify(cases));
  for (const failure of edge ? [true] : [false, true]) {
    const calls: string[] = [];
    let output = '';
    let exit = 0;
    const cli = new Command();
    registerDesktopVerbs(cli, line => { output = line; }, code => { exit = code; }, {
      remote: async (target, verb) => {
        assert.equal(target, host);
        calls.push(verb);
        if (edge && verb === 'recipe') {
          if (edge === 'host-loss') throw new Error('private-canary');
          return { output: 'private-canary' };
        }
        return { ok: !(failure && !edge && verb === 'click'), output: 'private-canary' };
      },
    });
    await cli.parseAsync(['parity', file, '--host', host], { from: 'user' });
    const report = JSON.parse(output);
    assert.deepEqual(calls, cases.map(row => row.verb));
    assert.deepEqual(report.rows.map((row: { verb: string }) => row.verb), verbs);
    assert.equal(report.rows.length, verbs.length);
    assert.equal(report.ok, !failure);
    assert.equal(exit, failure ? 1 : 0);
    assert.deepEqual(report.failures.map((row: { verb: string }) => row.verb), failure ? [edge ? 'recipe' : 'click'] : []);
    if (edge) assert.equal(report.failures[0].reason, edge === 'host-loss' ? 'browser-unavailable' : 'execution-failed');
    assert(!output.includes('private-canary'));
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-WIN-PARITY-SWEEP-PROOF',
  title: 'Browser parity executes all verbs and turns a failed remote result into a repair cell',
  async run(ctx) {
    await proveBrowserParity(ctx.universeRoot);
    ctx.recorder.event('browser.parity.proved', { verbs: DESKTOP_BROWSER_TOOL_NAMES.length, failureCells: 1, hardwareVerified: false });
    return { ok: true };
  },
}, ...(['host-loss', 'missing-success'] as const).map(edge => ({
  id: `GOAL-BROWSER-WIN-PARITY-SWEEP-${edge.toUpperCase()}`,
  title: `Browser parity retains recipe ${edge} and continues through the catalog`,
  async run(ctx: Parameters<SimWorldScenario['run']>[0]) {
    await proveBrowserParity(ctx.universeRoot, edge);
    ctx.recorder.event('browser.parity.edge.proved', { edge, hardwareVerified: false });
    return { ok: true as const };
  },
}))];
