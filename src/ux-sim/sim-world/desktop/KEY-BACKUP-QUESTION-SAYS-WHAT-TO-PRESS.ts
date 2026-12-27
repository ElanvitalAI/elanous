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
      w.deps.run = async (bin, args, options) => {
        const command = args.join(' ');
        if (command.startsWith('secret backup push')) sent.push(command);
        if (command === 'secret backup status --json') return { code: 0, stdout: JSON.stringify({ ok: true, remote: 'absent', vault: { owner: 'none', account: { companies: company ? ['example'] : [], companyLogins: company ? ['example'] : [] } } }) };
        if (command === 'secret list') return { code: 0, stdout: 'id\tstorage\tlast-test\nALPHA_KEY\tfile\tunknown\nBETA_KEY\tfile\tunknown\n' };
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
        assert.match(ui.shown(company ? 'owner-companies' : 'owner-mine') ?? '', /Recommended/);
        assert.deepEqual(sent, []);
        ui.click('owner-later');
        await run;
        assert.equal(last(w).finished, true);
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
