import { createMemberStore } from '../../../nexus/members/member-store.js';
import { firstRunPolicy } from '../../../../apps/desktop/src/first-run-setup.js';
import { mkdtempSync, writeFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { recoveryReceiver } from '../../../cli/backup-handoff.js';
import { simCli } from '../../in-process-cli.js';
import { memberFirstWorld, waitForMemberView } from '../desktop/member-first.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-DESKTOP-VAULT-SIGNIN-CLI-CONTRACT-PROOF',
  title: 'Desktop sign-in, empty account, encrypted backup, new machine recovery and deferred vault',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'vault-'));
    const db = join(root, 'members.sqlite');
    const store = createMemberStore({ path: db });
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const member = store.register({ sub: id, email: id + '@example.test', emailVerified: true, name: id },
      { consents: { privacy: 'v1', terms: 'v1' } }, now);
    store.provisionPlan({ plan: 'perks', entitlements: { 'backup.sync': true, 'backup.dataKinds': ['secrets'],
      'backup.maxSyncBytes': 268435456, 'backup.maxGenerations': 64 } }); // same fixture as secret-backup-cli.test
    store.assignPlan(member.id, 'perks');
    const token = store.createSession(member.id, now).token, secret = crypto.randomUUID();
    store.close();
    // The world has no network. Route fetch directly to the real SQLite member endpoint in each CLI child.
    const entrypoint = join(root, 'backup.mjs');
    const moduleUrl = (path: string) => JSON.stringify(new URL(path, import.meta.url).href);
    writeFileSync(entrypoint, `
      import { createMemberStore } from ${moduleUrl('../../../nexus/members/member-store.ts')};
      import { createMemberCloudBackupRoute } from ${moduleUrl('../../../nexus/members/member-cloud-backup-route.ts')};
      const memberStore = createMemberStore({ path: ${JSON.stringify(db)} });
      const route = createMemberCloudBackupRoute({ memberStore, dbPath: ${JSON.stringify(join(root, 'backups.sqlite'))},
        now: () => new Date(${JSON.stringify(now)}) });
      globalThis.fetch = (url, init) => route.handle(new Request(url, init));
      await import(${moduleUrl('../../../../bin/elanous.mjs')});
      route.close(); memberStore.close();
    `);
    let home = root;
    const cli = async (args: string[], stdinText?: string) => {
      const result = await simCli(['--config-dir', home, ...args], {
        mode: 'spawn', entrypoint, stateRoot: home, configRoot: home, stdinText,
        allowPaths: [['secret', 'backup'], ['secret', 'set']],
        env: { HOME: home, NODE_ENV: 'test' },
      });
      const output = result.stdout + result.stderr;
      if ([token, secret, 'ELN1-', stdinText].some(v => v && output.includes(v))) throw new Error('private output');
      return result;
    };
    const backup = async (op: string, input?: string) => {
      const result = await cli(['secret', 'backup', ...op.split(' '), '--json'], input);
      const line = result.stdout.trim().split('\n').at(-1);
      if (!line?.startsWith('{')) throw new Error('missing CLI response');
      const answer = JSON.parse(line);
      if (answer.ok !== (result.exitCode === 0)) throw new Error('exit mismatch');
      return answer;
    };
    try {
      if (!(await backup('session save', token)).ok || !(await backup('session status')).present
        || (process.platform !== 'win32' && (statSync(join(home, 'secret-backup/member.session')).mode & 0o777) !== 0o600))
        return { ok: false, diff: 'private session' };
      const status = await backup('status');
      if (status.remote !== 'absent') return { ok: false, diff: 'status ' + status.code };
      const restore = await backup('restore');
      if (restore.code !== 'BACKUP_NOT_FOUND') return { ok: false, diff: 'absent restore ' + restore.code };
      if ((await cli(['secret', 'set', 'OPENAI_API_KEY', '--stdin'], secret)).exitCode) return { ok: false, diff: 'seed' };
      if (!(await backup('push')).ok) return { ok: false, diff: 'upload' };
      const receiver = recoveryReceiver();
      const key = receiver.open((await backup('recovery-key', receiver.input)).wrapped);
      if ((await backup('session clear')).present !== false || (await backup('session status')).present !== false)
        return { ok: false, diff: 'clear' };
      home = mkdtempSync(join(root, 'new-'));
      if (!(await backup('session save', token)).ok || (await backup('status')).remote !== 'unknown'
        || (await backup('restore --recovery-key-stdin', key + 'x')).code !== 'BACKUP_RECOVERY_KEY_INVALID'
        || (await backup('restore --recovery-key-stdin', key)).count !== 1 || (await backup('status')).remote !== 'present')
        return { ok: false, diff: 'new machine' };
      const w = memberFirstWorld();
      w.deps.detect = async () => ({ state: 'needs-brain', bin: 'elanous', baseUrl: firstRunPolicy().member.sessionCookieUrl, setupMode: false });
      const run = w.deps.run;
      w.deps.run = (bin, args, opts) => args.join(' ') === 'secret backup session save --json'
        ? Promise.reject(new Error('disk unavailable')) : run(bin, args, opts);
      const setup = w.setup.start();
      await waitForMemberView(() => w.views.at(-1)?.account?.phase === 'ask');
      w.setup.answerAccount(true);
      await setup;
      const view = w.views.at(-1)!;
      const ok = !!view.vaultDeferred && view.finished && view.steps.some(s => s.id === 'brain' && s.status === 'skipped');
      ctx.recorder.event('vault.deferred', { continued: !!ok });
      return ok ? { ok: true } : { ok: false, diff: 'setup stopped' };
    } catch {
      return { ok: false, diff: 'CLI contract or private output check failed' };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
