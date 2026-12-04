// ENT-ADMIN-CLI: exercise the real Commander handlers with an isolated SQLite device.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerMembersOrgCommands } from '../../../cli/members-org-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ENT-ADMIN-CLI',
  title: 'Enterprise organization admin commands print exact output and reject non-representatives',
  async run(ctx) {
    const db = join(ctx.universeRoot, 'members.sqlite');
    const deniedDb = join(ctx.universeRoot, 'denied.sqlite');
    const owner = 'owner@example.invalid';
    const hash = createHash('sha256').update(owner).digest('hex');
    async function invoke(args: string[], actor: string, path = db) {
      const stdout: string[] = [], stderr: string[] = [];
      let code = 0;
      const program = new Command();
      program.exitOverride();
      registerMembersOrgCommands(program, {
        env: { NODE_ENV: 'test', ELANOUS_RESERVED_JOOSUNG_GOOGLE_EMAIL_SHA256: hash, ELANOUS_MEMBER_ADMIN_EMAIL: actor },
        defaultDbPath: () => path,
        now: () => Date.parse('2026-12-01T09:00:00.000Z'),
        output: { log: m => stdout.push(m), error: m => stderr.push(m) },
        exit: c => { code = c; },
      });
      await program.parseAsync(['node', 'eln', 'members', 'org', ...args]);
      ctx.recorder.event('enterprise.command', { args, code, stdout, stderr });
      return { code, stdout, stderr };
    }
    const commands = [
      ['create', '--slug', 'client-k', '--name', 'Client K'],
      ['code', 'issue', 'client-k', '--code', 'CLIENTK-2027', '--max-uses', '50'],
      ['list'], ['members', 'client-k'], ['plan', 'client-k', 'enterprise-pro'],
    ];
    ctx.recorder.step('raw output');
    const outputs = [];
    for (const command of commands) outputs.push(await invoke(command, owner));
    // Random database IDs are checked for their format, then normalized, not used as expected values.
    const normalize = (s: string) => s.replace(/org_[a-f0-9-]+/g, '<org-id>').replace(/oev_[a-f0-9-]+/g, '<event-id>');
    const expected = [
      'created org <org-id> slug=client-k name="Client K" plan=enterprise-trial status=active trial_ends_at=none',
      'https://elanous.ai/members?code=CLIENTK-2027  # org=client-k code=CLIENTK-2027 max_uses=50 ends_at=none',
      '<org-id>\tclient-k\tClient K\tplan=enterprise-trial\tstatus=active\tmembers=0\tcodes=1\ttrial_ends_at=none',
      'no members in org client-k',
      'org plan updated: org=client-k enterprise-trial -> enterprise-pro status=active trial_ends_at=none event=org.plan.changed(<event-id>)',
    ];
    for (let i = 0; i < outputs.length; i++) {
      const actual = outputs[i]!;
      if (actual.code !== 0 || actual.stderr.length !== 0 || actual.stdout.length !== 1 || normalize(actual.stdout[0]!) !== expected[i]) {
        return { ok: false, reason: 'raw-output', diff: `raw output ${commands[i]!.join(' ')}: ${JSON.stringify(actual)}` };
      }
    }
    ctx.recorder.step('non-owner refusal');
    for (const command of commands) {
      const actual = await invoke(command, 'outsider@example.invalid', deniedDb);
      if (actual.code !== 3 || actual.stdout.length !== 0 || JSON.stringify(actual.stderr) !== JSON.stringify(['platform admin refused: caller email does not match reserved platform owner digest']) || existsSync(deniedDb)) {
        return { ok: false, reason: 'non-owner-refusal', diff: `non-owner refusal ${command.join(' ')}: ${JSON.stringify(actual)}` };
      }
    }
    return { ok: true };
  },
}];
