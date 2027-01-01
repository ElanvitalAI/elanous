// OP63331/63342 — the desktop account question and its session writer.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { memberFirstWorld, waitForMemberView } from '../desktop/member-first.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONBOARD-MEMBER-SKIP',
  title: 'Onboarding preserves members and skips without writing',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'member');
    mkdirSync(root, { recursive: true });
    const consent = join(root, 'consent.json');
    const session = join(root, 'session');
    const save = 'secret backup session save --json';
    const status = 'secret backup status --json';

    async function launch(name: string, choice?: 'later' | 'cancel', fault?: 'read' | 'write') {
      const w = memberFirstWorld({ consent: existsSync(consent) ? JSON.parse(readFileSync(consent, 'utf8')) : null });
      const calls: string[] = [];
      const writes: string[] = [];
      const cli = w.deps.run;
      w.deps.writeConsent = value => {
        w.state.consent = value;
        writeFileSync(consent, JSON.stringify(value));
      };
      w.deps.member!.readSession = async () => {
        if (fault === 'read') throw new Error('synthetic read failure');
        if (choice === 'cancel') return await new Promise<string | null>(() => {});
        return name === 'restart' ? readFileSync(session, 'utf8') : 'synthetic-current-session';
      };
      w.deps.run = async (bin, args, options) => {
        const command = args.join(' ');
        calls.push(command);
        if (command === save) {
          assert.equal(options.input, 'synthetic-current-session');
          if (fault === 'write') {
            writes.push('save:failed');
            return { code: 1, stdout: '{"ok":false,"code":"BACKUP_FAILED"}' };
          }
          writeFileSync(session, options.input);
          writes.push('save:committed');
        }
        if (command === status) return { code: 0, stdout: '{"ok":true,"remote":"present"}' };
        return cli(bin, args, options);
      };
      const view = () => w.views.at(-1)!;
      const run = w.setup.start();
      const other = name === 'concurrent' ? w.setup.start() : undefined;
      if (choice) {
        await waitForMemberView(() => view()?.account?.phase === 'ask');
        w.setup.answerAccount(choice === 'cancel');
        if (choice === 'cancel') {
          await waitForMemberView(() => view()?.account?.phase === 'signing-in');
          w.setup.answerAccount(false);
          await waitForMemberView(() => view()?.account?.phase === 'ask');
          assert.equal(w.state.consent?.account, undefined, 'cancel alone must not remember a skip');
          w.setup.answerAccount(false);
        }
        await waitForMemberView(() => view()?.vault?.phase === 'create');
        w.setup.answerVault();
      }
      if (fault === 'write') {
        await waitForMemberView(() => !!view()?.memberIssue);
        w.setup.answerMemberIssue(false);
      }
      await Promise.all([run, other]);
      const steps = view().steps.map(s => `${s.id}:${s.status}`);
      ctx.recorder.event('onboarding.member', { name, steps, calls, writes });
      w.setup.dispose();
      return { steps, calls, writes };
    }

    for (const choice of ['later', 'cancel'] as const) {
      writeFileSync(consent, '{}');
      const result = await launch(choice, choice);
      assert.deepEqual(result.steps, ['account:skipped', 'vault:done', 'open:done']);
      assert.deepEqual(result.calls, ['secret list']);
      assert.deepEqual(result.writes, []);
      assert.equal(existsSync(session), false);
    }
    writeFileSync(consent, '{"account":"signed-in"}');
    writeFileSync(session, 'original');
    for (const fault of ['read', 'write'] as const) {
      const result = await launch(fault, undefined, fault);
      assert.deepEqual(result.steps, ['vault:skipped', 'backup:skipped', 'open:done']);
      assert.deepEqual(result.calls, fault === 'read' ? [] : [save]);
      assert.deepEqual(result.writes, fault === 'read' ? [] : ['save:failed']);
      assert.equal(readFileSync(session, 'utf8'), 'original');
      assert.equal(readFileSync(consent, 'utf8'), '{"account":"signed-in"}');
    }
    for (const name of ['existing', 'concurrent', 'restart']) {
      const result = await launch(name);
      assert.deepEqual(result.steps, ['vault:skipped', 'backup:skipped', 'open:done']);
      assert.deepEqual(result.calls, [save, status, 'secret backup restore --json', 'secret list', status, 'secret backup push --json']);
      assert.deepEqual(result.writes, ['save:committed']);
      assert.equal(readFileSync(session, 'utf8'), 'synthetic-current-session');
    }
    return { ok: true };
  },
}];
