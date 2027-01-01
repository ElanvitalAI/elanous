import assert from 'node:assert/strict';
import { world, screen, until, last } from './DESKTOP-ACCOUNT-STEP-GOES-BACK.js';
import { FirstRunSetup } from '../../../../apps/desktop/src/first-run-setup.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'KEY-BACKUP-QUESTION-SAYS-WHAT-TO-PRESS',
  title: 'A backup question a person can answer',
  async run() {
    for (const company of [true, false]) {
      const w = world({ signsIn: true, remote: 'absent' });
      const ui = screen(w);
      const original = w.deps.run;
      const sent: string[] = [];
      const secretCommands: string[] = [];
      const canarySecret = 'KEY_BACKUP_CARD_CANARY_SECRET_59455';
      let opened = 0;
      w.deps.openApp = () => { opened += 1; };
      w.deps.run = async (bin, args, options) => {
        const command = args.join(' ');
        if (command.startsWith('secret ')) secretCommands.push(command);
        if (command.startsWith('secret backup push')) sent.push(command);
        if (command === 'secret backup status --json') {
          const status = { ok: true, remote: 'absent', vault: { owner: 'none', account: { companies: company ? ['example'] : [], companyLogins: company ? ['example'] : [] } } };
          return { code: 0, stdout: JSON.stringify({ ...status, backupKeys: { count: 2 } }) };
        }
        if (command === 'secret list') return { code: 0, stdout: 'id\tstorage\tlast-test\nALPHA_KEY\tfile\tunknown\nBETA_KEY\tfile\tunknown\n' + `nexus.app-auth-signing-key\tfile\tunknown\t${canarySecret}\n` };
        if (command.startsWith('secret ') && command !== 'secret backup status --json') {
          const stdout = command === 'secret backup session save --json' ? `{"ok":true,"canary":"${canarySecret}"}` : canarySecret;
          return { code: 0, stdout };
        }
        return original(bin, args, options);
      };
      const run = w.setup.start();
      try {
        await until(() => !!last(w).account);
        ui.click('account-yes');
        await until(() => !!last(w).vaultOwner?.backup);
        assert.deepEqual((last(w).vaultOwner as { keyNames?: string[] }).keyNames, ['ALPHA_KEY', 'BETA_KEY']);
        const card = ['owner-title', 'owner-why', 'owner-keys', 'owner-mine', 'owner-companies', 'owner-later', 'owner-after'].map(id => ui.shown(id) ?? '').join(' ');
        assert.match(card, /2/);
        assert.match(card, /ALPHA_KEY/);
        assert.match(card, /BETA_KEY/);
        assert.match(card, /Recommended/);
        assert.match(card, /works the same/i);
        assert.match(card, /Settings.*Vault/i);
        assert.doesNotMatch(card, /\tfile|unknown/);
        assert.doesNotMatch(card, new RegExp(canarySecret));
        assert.deepEqual([...new Set(secretCommands)].filter(command => command !== 'secret backup session save --json').sort(), ['secret backup status --json', 'secret list'].sort(), 'only status and names may be read for the card');
        assert.deepEqual(secretCommands.filter(command => /^secret (get|show|export)\b/.test(command)), [], 'key values must not be read for the card');
        assert.match(ui.shown(company ? 'owner-companies' : 'owner-mine') ?? '', /Recommended/);
        assert.match(ui.shown(company ? 'owner-companies' : 'owner-mine') ?? '', company ? /Recommended: signed in with the company account/i : /Recommended: your personal account/i);
        assert.match(card, /Nothing is sent until you choose/i);
        assert.deepEqual(sent, []);
        assert.deepEqual(secretCommands.filter(command => /^secret backup (push|restore|upload)\b/.test(command)), [], 'no backup transfer before a choice');
        ui.click('owner-later');
        await run;
        assert.equal(last(w).finished, true);
        assert.equal(opened, 1, 'Later opens the app');
        assert.deepEqual(sent, []);
        for (const flow of ['first-run', 'update'] as const) {
          const restarted = new FirstRunSetup({ ...w.deps, flow });
          const seen: boolean[] = [];
          restarted.onChange(view => { if (view.vaultOwner) seen.push(true); });
          try {
            await restarted.start();
            assert.deepEqual(seen, [], `${flow} must not re-ask`);
            assert.deepEqual(sent, []);
          } finally { restarted.dispose(); }
        }
      } finally { w.setup.dispose(); await run; ui.close(); }
    }
    return { ok: true };
  },
}];
