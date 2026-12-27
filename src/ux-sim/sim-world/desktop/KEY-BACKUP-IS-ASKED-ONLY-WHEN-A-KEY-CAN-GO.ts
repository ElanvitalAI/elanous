import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pushOwn, statusOwn } from '../../../cli/vault-owner.fixture.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { last, screen, until, world } from './DESKTOP-ACCOUNT-STEP-GOES-BACK.js';

const SHOWN_KEY = 'ELN1-SYNTH-SHOWN';

type StoredEnvelope = { id: string; generation: number; sha256?: string; [key: string]: unknown };

function fakeBackupFetch() {
  let stored: StoredEnvelope | null = null;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if (url.pathname === '/v1/members/secret-backups' && (!init?.method || init.method === 'GET')) {
      return Response.json({ backups: stored ? [{ id: stored.id, generation: stored.generation }] : [] });
    }
    if (url.pathname === '/v1/members/secret-backups' && init?.method === 'POST') {
      const envelope = JSON.parse(String(init.body)) as StoredEnvelope;
      stored = envelope;
      return Response.json({ id: envelope.id, generation: envelope.generation, sha256: envelope.sha256 }, { status: 201 });
    }
    if (stored && url.pathname === `/v1/members/secret-backups/${stored.id}` && (!init?.method || init.method === 'GET')) {
      return Response.json(stored);
    }
    return Response.json({ code: 'BACKUP_NOT_FOUND' }, { status: 404 });
  }) as unknown as typeof fetch;
  return { fetch: fetchImpl, getStored: () => stored };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'KEY-BACKUP-IS-ASKED-ONLY-WHEN-A-KEY-CAN-GO',
  title: 'The backup offer follows the keys the backup can take',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'backup-offer-'));
    try {
      let names = ['OTHER_SYNTHETIC_KEY', 'nexus.app-auth-signing-key'];
      const deps = { listSecrets: async () => names, stateDir: root,
        fetch: (async () => Response.json({ backups: [] })) as unknown as typeof fetch };
      const options = { baseUrl: 'https://example.test', session: 'synthetic-session', identityFile: join(root, 'identity') };
      const status = async () => await statusOwn(options, deps) as unknown as { backupKeys?: { count: number; localOnly: string[] } };
      const first = await status();
      if (first.backupKeys?.count !== 0 || !first.backupKeys.localOnly.includes('OTHER_SYNTHETIC_KEY'))
        return simWorldFailure(JSON.stringify(first), 'Only non-exportable keys must not produce a backup offer');
      names = [...names, 'OPENAI_API_KEY'];
      const second = await status();
      if (second.backupKeys?.count !== 1) return simWorldFailure(JSON.stringify(second), 'One exportable key must be offered');
      ctx.recorder.event('backup.keys', { count: second.backupKeys.count });

      // C1 & U1: through the shipped desktop entry, a computer with only non-exportable keys is not offered backup and continues setup.
      {
        const c1Names = ['OTHER_SYNTHETIC_KEY', `LOCAL_ONLY_SEED_${ctx.seed}`, 'nexus.app-auth-signing-key'];
        const c1Server = fakeBackupFetch();
        const c1Opts = { baseUrl: 'https://example.test', session: `synthetic-c1-${ctx.seed}`, identityFile: join(root, `c1-${ctx.seed}-id`) };
        const w = world({ remote: 'absent' });
        const ui = screen(w);
        const originalRun = w.deps.run;
        const originalOpenApp = w.deps.openApp;
        let appOpened = false;
        let backupPrompted = false;
        let pushCalls = 0;
        w.setup.onChange((view) => { if (view.backup || view.vaultOwner?.backup) backupPrompted = true; });
        w.deps.openApp = (url) => { appOpened = true; originalOpenApp(url); };
        w.deps.run = async (bin, args, o) => {
          const line = args.join(' ');
          if (line === 'secret list') return { code: 0, stdout: `id\tstorage\tlast-test\n${c1Names.map((n) => `${n}\tfile\tunknown`).join('\n')}\n` };
          if (line === 'secret backup status --json') {
            const st = await statusOwn(c1Opts, { listSecrets: async () => c1Names, stateDir: join(root, `c1-${ctx.seed}-state`), fetch: c1Server.fetch });
            return { code: 0, stdout: `${JSON.stringify({ ok: true, ...st })}\n` };
          }
          if (line.startsWith('secret backup push')) pushCalls += 1;
          return originalRun(bin, args, o);
        };
        const run = w.setup.start();
        try {
          await until(() => last(w).account?.phase === 'ask');
          ui.click('account-yes');
          await until(() => last(w).finished || !!last(w).backup || !!last(w).vaultOwner?.backup);
          if (backupPrompted) return simWorldFailure(JSON.stringify(last(w)), 'C1: non-exportable keys must not trigger a backup prompt');
          assert.equal(last(w).finished, true);
          assert.equal(appOpened, true);
          assert.equal(pushCalls, 0);
          ctx.recorder.event('backup.c1.non_exportable_skipped', { seed: ctx.seed, localOnly: c1Names.length, appOpened });
        } finally {
          w.deps.openApp = originalOpenApp;
          w.deps.run = originalRun;
          w.setup.dispose();
          await run.catch(() => {});
          ui.close();
        }
      }

      // C2: one exportable key -> backup prompt is offered and that key is included in the backup.
      {
        const c2Names = ['OTHER_SYNTHETIC_KEY', 'nexus.app-auth-signing-key', 'OPENAI_API_KEY'];
        const c2Server = fakeBackupFetch();
        const c2Opts = { baseUrl: 'https://example.test', session: `synthetic-c2-${ctx.seed}`, identityFile: join(root, `c2-${ctx.seed}-id`) };
        const pushedSecretIds: string[] = [];
        const w = world({ remote: 'absent' });
        const ui = screen(w);
        const originalRun = w.deps.run;
        const originalOpenApp = w.deps.openApp;
        let appOpened = false;
        let backupPrompted = false;
        w.setup.onChange((view) => { if (view.backup?.phase === 'offer' || view.vaultOwner?.backup) backupPrompted = true; });
        w.deps.openApp = (url) => { appOpened = true; originalOpenApp(url); };
        w.deps.run = async (bin, args, o) => {
          const line = args.join(' ');
          if (line === 'secret list') return { code: 0, stdout: `id\tstorage\tlast-test\n${c2Names.map((n) => `${n}\tfile\tunknown`).join('\n')}\n` };
          if (line === 'secret backup status --json') {
            const st = await statusOwn(c2Opts, { listSecrets: async () => c2Names, stateDir: join(root, `c2-${ctx.seed}-state`), fetch: c2Server.fetch });
            return { code: 0, stdout: `${JSON.stringify({ ok: true, ...st })}\n` };
          }
          if (line.startsWith('secret backup push')) {
            const res = await pushOwn(c2Opts, {
              listSecrets: async () => c2Names,
              getSecret: async (id) => { pushedSecretIds.push(id); return id === 'OPENAI_API_KEY' ? `sk-synthetic-${ctx.seed}` : undefined; },
              stateDir: join(root, `c2-${ctx.seed}-state`),
              fetch: c2Server.fetch,
            });
            return { code: 0, stdout: `${JSON.stringify({ ok: true, ...res })}\n` };
          }
          return originalRun(bin, args, o);
        };
        const run = w.setup.start();
        try {
          await until(() => last(w).account?.phase === 'ask');
          ui.click('account-yes');
          await until(() => last(w).backup?.phase === 'offer' || !!last(w).vaultOwner?.backup);
          assert.equal(backupPrompted, true);
          if (last(w).vaultOwner?.backup) ui.click('owner-mine');
          else ui.click('backup-yes');
          await until(() => last(w).backup?.phase === 'saved-key');
          w.setup.answerBackup('saved');
          await until(() => last(w).backup?.phase === 'check-key');
          const check = last(w).backup;
          if (!check || check.phase !== 'check-key') return simWorldFailure(JSON.stringify(last(w)), 'C2: missing recovery check');
          const selected = check.questions.map((q) => q.choices.indexOf(q.part === 'start' ? SHOWN_KEY.slice(0, 12) : SHOWN_KEY.slice(-12)));
          w.setup.answerRecoveryCheck([selected[0]!, selected[1]!]);
          await until(() => last(w).finished);
          assert.equal(appOpened, true);
          assert.deepEqual(pushedSecretIds, ['OPENAI_API_KEY']);
          assert.ok(c2Server.getStored(), 'C2: backup must be uploaded to server');
          ctx.recorder.event('backup.c2.exportable_included', { seed: ctx.seed, pushedSecretIds, appOpened });
        } finally {
          w.deps.openApp = originalOpenApp;
          w.deps.run = originalRun;
          w.setup.dispose();
          await run.catch(() => {});
          ui.close();
        }
      }

      // C3: empty push result -> one calm line with Continue, and continuing opens the app.
      {
        const c3Server = fakeBackupFetch();
        const c3Opts = { baseUrl: 'https://example.test', session: `synthetic-c3-${ctx.seed}`, identityFile: join(root, `c3-${ctx.seed}-id`) };
        const w = world({ remote: 'absent' });
        const ui = screen(w);
        const originalRun = w.deps.run;
        const originalOpenApp = w.deps.openApp;
        let appOpened = false;
        let pushCalls = 0;
        w.deps.openApp = (url) => { appOpened = true; originalOpenApp(url); };
        w.deps.run = async (bin, args, o) => {
          const line = args.join(' ');
          if (line === 'secret list') return { code: 0, stdout: 'id\tstorage\tlast-test\nOPENAI_API_KEY\tfile\tunknown\n' };
          if (line === 'secret backup status --json') {
            const st = await statusOwn(c3Opts, { listSecrets: async () => ['OPENAI_API_KEY'], stateDir: join(root, `c3-${ctx.seed}-state`), fetch: c3Server.fetch });
            return { code: 0, stdout: `${JSON.stringify({ ok: true, ...st })}\n` };
          }
          if (line.startsWith('secret backup push')) {
            pushCalls += 1;
            try {
              await pushOwn(c3Opts, { listSecrets: async () => ['OTHER_SYNTHETIC_KEY'], stateDir: join(root, `c3-${ctx.seed}-state`), fetch: c3Server.fetch });
              return { code: 0, stdout: `${JSON.stringify({ ok: true })}\n` };
            } catch (err) {
              const code = err instanceof Error ? err.message : 'BACKUP_EMPTY';
              return { code: 0, stdout: `${JSON.stringify({ ok: false, code })}\n` };
            }
          }
          return originalRun(bin, args, o);
        };
        const run = w.setup.start();
        try {
          await until(() => last(w).account?.phase === 'ask');
          ui.click('account-yes');
          await until(() => last(w).backup?.phase === 'offer' || !!last(w).vaultOwner?.backup);
          if (last(w).vaultOwner?.backup) ui.click('owner-mine');
          else ui.click('backup-yes');
          await until(() => last(w).memberIssue?.reason === 'nothing');
          assert.equal(ui.shown('member-issue-reason'), 'No keys to back up yet');
          assert.equal(ui.shown('member-retry'), null);
          assert.equal(ui.shown('member-open'), 'Continue');
          ui.click('member-open');
          await until(() => last(w).finished);
          assert.equal(appOpened, true);
          assert.equal(pushCalls, 1);
          ctx.recorder.event('backup.c3.empty_push_continue', { seed: ctx.seed, appOpened });
        } finally {
          w.deps.openApp = originalOpenApp;
          w.deps.run = originalRun;
          w.setup.dispose();
          await run.catch(() => {});
          ui.close();
        }
      }

      // E1: older CLI without backupKeys.count -> neither prompts twice nor blocks the app.
      {
        const w = world({ remote: 'absent' });
        const ui = screen(w);
        const originalRun = w.deps.run;
        const originalOpenApp = w.deps.openApp;
        let appOpened = false;
        let backupPromptCount = 0;
        let pushCalls = 0;
        w.setup.onChange((view) => { if (view.backup?.phase === 'offer' || view.vaultOwner?.backup) backupPromptCount += 1; });
        w.deps.openApp = (url) => { appOpened = true; originalOpenApp(url); };
        w.deps.run = async (bin, args, o) => {
          const line = args.join(' ');
          if (line === 'secret list') return { code: 0, stdout: 'id\tstorage\tlast-test\nOPENAI_API_KEY\tfile\tunknown\n' };
          if (line === 'secret backup status --json') {
            return { code: 0, stdout: `${JSON.stringify({ ok: true, remote: 'absent', generation: null, localGeneration: null })}\n` };
          }
          if (line.startsWith('secret backup push')) pushCalls += 1;
          return originalRun(bin, args, o);
        };
        const run = w.setup.start();
        try {
          await until(() => last(w).account?.phase === 'ask');
          ui.click('account-yes');
          await until(() => last(w).finished || !!last(w).backup || !!last(w).vaultOwner?.backup);
          if (backupPromptCount > 0) return simWorldFailure(JSON.stringify(last(w)), 'E1: older CLI without backupKeys.count must not prompt for backup');
          assert.equal(last(w).finished, true);
          assert.equal(appOpened, true);
          assert.equal(pushCalls, 0);
          ctx.recorder.event('backup.e1.older_cli_unblocked', { seed: ctx.seed, backupPromptCount, appOpened });
        } finally {
          w.deps.openApp = originalOpenApp;
          w.deps.run = originalRun;
          w.setup.dispose();
          await run.catch(() => {});
          ui.close();
        }
      }

      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
