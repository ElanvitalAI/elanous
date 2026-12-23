import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { BrowserContract, parseContractPolicy } from '../../../browser-contract/contract.js';
import type { OfficeForm } from '../../../browser-shared/office-webapp-pack.js';
import { signRecipeBody } from '../../../browser-shared/recipe-signing.js';
import { parseWorldPolicy } from '../../../browser-world/policy.js';
import { StepLedger } from '../../../browser-world/receipts.js';
import { registerDesktopVerbs } from '../../../cli/browser-door.js';
import { runHelpdesk, type OfficeJobPort } from '../../../office-helpdesk/entry.js';
import type { HelpdeskRecipe } from '../../../office-helpdesk/recipe.js';
import { OfficeRelayBrowserApproval } from '../../../rtcu/office-relay-browser-approval.js';
import { runBrowserAction } from '../../../tool-runtime/browser-contract-runtimes.js';
import type { SimWorldScenario } from '../types.js';
import { officeBrowser, officeUrl } from './office-webapp-portals.js';

/** The person saves the pages with `eln browser form-site`; the agent asks through the browser_act tool. */
async function office(root: string, options: Parameters<typeof officeBrowser>[0] = {}) {
  const browser = officeBrowser(options);
  const contract = new BrowserContract(parseContractPolicy(), {
    runTool: browser.runTool, present: body => body === 'desktop', visitDriver: async () => null,
    shotPath: () => join(root, 'shot.png'), configDir: () => root, now: Date.now,
  });
  const said: string[] = [];
  const cli = async (...argv: string[]) => {
    let code = 0;
    const program = new Command();
    registerDesktopVerbs(program, line => { said.push(line); }, n => { code = n; }, { formRoot: root });
    await program.parseAsync(argv, { from: 'user' });
    return code;
  };
  for (const form of ['approval', 'board', 'attendance'] as const) assert.equal(await cli('form-site', officeUrl(form), form), 0);
  const fill = (form: OfficeForm, values: Record<string, unknown>, url = officeUrl(form)) =>
    runBrowserAction(contract, { action: 'fill-form', values }, { url }, undefined, () => root) as Promise<Record<string, unknown>>;
  return { browser, cli, said, fill };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-BROWSER-OFFICE-WEBAPP-RECIPE-PACK-PROOF',
    title: 'browser_act fills in the office form a person saved, and the person sends it',
    async run(ctx) {
      const { browser, cli, said, fill } = await office(ctx.universeRoot);
      const ledger = new StepLedger(ctx.universeRoot, parseWorldPolicy());
      const relay = new OfficeRelayBrowserApproval(ledger, {
        async observe() { return { revision: 'rev-1', secureDesktop: false, stopped: false }; },
        async fill() { return (await fill('approval', { requestId: `req-${ctx.seed}`, decision: 'approve' })).ok ? 'filled' : 'needs-human'; },
        async submit() { browser.press(); return 'submitted'; },
        async replan() {},
      });
      assert.equal(await relay.start('handle:approval-artifact'), 'waiting');
      assert.deepEqual(browser.sent.approval, []);
      assert.match(browser.handedOff, /nothing was sent/);
      assert.equal(await relay.tap(relay.confirmation()!.card!.id, 'approve'), 'submitted');
      assert.deepEqual(browser.sent.approval, [{ requestId: `req-${ctx.seed}`, decision: 'approve' }]);

      const signingKey = randomBytes(32).toString('hex');
      const recipeDir = join(ctx.universeRoot, 'recipes', 'office');
      mkdirSync(recipeDir, { recursive: true });
      const body: HelpdeskRecipe = {
        schema: 'recipe@1', kind: 'office', name: 'printer-offline-web', revision: 1, symptoms: ['printer offline'],
        steps: [
          { phase: 'diagnose', layer: 'api', operation: 'cim-event-log', finding: 'spooler-stopped' },
          { phase: 'repair', layer: 'api', operation: 'print-spooler-restart' },
          { phase: 'confirm', layer: 'screen', operation: 'skydive', expected: 'spooler-running' },
        ],
      };
      writeFileSync(join(recipeDir, 'printer.json'), JSON.stringify({ body, sig: signRecipeBody(body, signingKey) }));
      const job: OfficeJobPort = {
        async run(_target, step) {
          if (step.phase === 'diagnose') return { status: 'done', cim: true, eventLog: true, finding: step.finding };
          if (step.phase === 'repair') return { status: 'done' };
          assert.equal((await fill('board', { title: 'Spooler restored', body: `Run ${ctx.seed} confirmed` })).ok, true);
          browser.press();
          assert.equal((await fill('attendance', { status: 'on-duty', note: `helpdesk-${ctx.seed}` })).ok, true);
          browser.press();
          return { status: 'done', observed: step.expected, captureHandle: 'handle:cap-1' };
        },
      };
      const helpdesk = await runHelpdesk({ symptom: 'printer offline', targetHandle: 'handle:win-office-1' }, { root: ctx.universeRoot, signingKey, job });
      assert.equal(helpdesk.status, 'done');
      assert.equal(browser.sent.board.length + browser.sent.attendance.length, 2);
      // The tool itself never presses anything.
      assert.ok(browser.calls.every(call => !call.tool.includes('click') && call.args.submit === undefined));

      // Only a saved page: another path, a look-alike site, plain http and a forgotten page are not filled in.
      const before = browser.calls.length;
      const values = { title: 'Notice', body: 'Text' };
      for (const url of [`${officeUrl('board')}/other`, 'https://board.office.test.evil.test/form', 'http://board.office.test/form', 'not an address']) {
        assert.equal((await fill('board', values, url)).code, 'no-recipe');
      }
      assert.equal((await fill('board', values, `${officeUrl('board')}?draft=1`)).ok, true);
      const typedBefore = browser.calls.filter(call => call.tool === 'desktop_browser_type').length;
      assert.equal(await cli('form-site', officeUrl('board'), '--remove'), 0);
      assert.equal((await fill('board', values)).code, 'no-recipe');
      assert.equal(browser.calls.filter(call => call.tool === 'desktop_browser_type').length, typedBefore);
      assert.ok(browser.calls.length > before);
      for (const wrong of [['form-site', 'http://a.test/', 'board'], ['form-site', officeUrl('board'), 'payment'], ['form-site', officeUrl('board'), 'board', '--field', 'salary=#x']]) {
        assert.equal(await cli(...wrong), 1);
      }
      await cli('form-site');
      assert.deepEqual(Object.keys(JSON.parse(said.at(-1)!)).sort(), [officeUrl('approval'), officeUrl('attendance')]);

      ctx.recorder.event('browser.office-webapp-pack', { forms: 3, relay: relay.state, helpdesk: helpdesk.status });
      return { ok: true };
    },
  },
  {
    id: 'BROWSER-OFFICE-WEBAPP-LAYOUT-SELF-HEAL',
    title: 'A field that moved is found by its form name; a field that is gone stops the form unsent',
    async run(ctx) {
      const { browser, cli, fill } = await office(ctx.universeRoot, { layouts: { approval: 'renamed', board: 'gone' } });
      const healed = await fill('approval', { requestId: `req-${ctx.seed}`, decision: 'approve' });
      assert.equal(healed.ok, true);
      assert.ok((healed.stages as string[]).includes('recipe:retryable') && (healed.stages as string[]).some(stage => stage.startsWith('selfHeal:')));
      assert.deepEqual(browser.typed(), { requestId: `req-${ctx.seed}`, decision: 'approve' });

      const gone = await fill('board', { title: 'Notice', body: 'Text' });
      assert.deepEqual([gone.ok, gone.code, gone.filled], [false, 'form-incomplete', []]);
      assert.match(browser.handedOff, /no field for «title»/);
      assert.deepEqual(browser.typed(), {});

      // A missing, empty or extra value opens nothing.
      const calls = browser.calls.length;
      for (const values of [{ status: 'present' }, { status: 'present', note: ' ' }, { status: 'present', note: 'x', salary: '1' }]) {
        assert.equal((await fill('attendance', values)).code, 'bad-request');
      }
      assert.equal(browser.calls.length, calls);

      // The person can say where a field is.
      assert.equal(await cli('form-site', officeUrl('attendance'), 'attendance', '--field', 'status=[name="status"]'), 0);
      assert.equal((await fill('attendance', { status: 'present', note: 'x' })).ok, true);
      assert.equal(browser.calls.filter(call => call.tool === 'desktop_browser_type').at(-2)!.args.selector, '[name="status"]');

      // Refused in the middle: what is on the page stays, the rest is the person's, and no other place is tried.
      const cut = await office(join(ctx.universeRoot, 'cut'), { lostAfter: 1 });
      const half = await cut.fill('approval', { requestId: 'r', decision: 'approve' });
      assert.deepEqual([half.ok, half.filled], [false, ['requestId']]);
      assert.equal(cut.browser.calls.filter(call => call.tool === 'desktop_browser_type').length, 2);
      assert.deepEqual([...Object.values(browser.sent), ...Object.values(cut.browser.sent)].flat(), []);
      ctx.recorder.event('browser.office-webapp.self-heal', { stages: (healed.stages as string[]).join(',') });
      return { ok: true };
    },
  },
  {
    id: 'BROWSER-OFFICE-WEBAPP-SESSION-RELOGIN',
    title: 'A sign-in page instead of the form gets nothing typed; after the sign-in the same request fills the form',
    async run(ctx) {
      const { browser, fill } = await office(ctx.universeRoot, { signedOut: 'attendance' });
      const values = { status: 'present', note: `shift-${ctx.seed}` };
      const stopped = await fill('attendance', values);
      assert.deepEqual(stopped.signIn, { host: 'sso.office.test' });
      assert.deepEqual(stopped.filled, []);
      assert.ok(!browser.calls.some(call => call.tool === 'desktop_browser_type'));
      browser.signIn();
      assert.equal((await fill('attendance', values)).ok, true);
      assert.deepEqual(browser.typed(), values);
      browser.press();
      assert.deepEqual(browser.sent.attendance, [values]);
      const unseen = await office(join(ctx.universeRoot, 'unseen'), { signedOut: 'attendance', unseen: true });
      assert.equal((await unseen.fill('attendance', values)).code, 'other-page');
      assert.ok(!unseen.browser.calls.some(call => call.tool === 'desktop_browser_type'));
      ctx.recorder.event('browser.office-webapp.relogin', { before: 'sign-in', after: 'filled' });
      return { ok: true };
    },
  },
];
