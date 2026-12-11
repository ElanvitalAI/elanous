import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { makePrManager, type CmdRunner } from '../../../autopilot/pr-manager.js';
import { prodInstanceRoot } from '../../../instance/resolve.js';
import { defaultMsgStorePath } from '../../../msg/msg-path.js';
import { openMsgStoreReadOnly } from '../../../msg/msg-store.js';
import { guardNewPr } from '../../../pr-tool/census.js';

export interface GuardMailObservation {
  drafts: number;
  localAlerts: number;
  productionMailboxCreated: boolean;
  installedElnCalls: number;
}

function observeGuardMail(): GuardMailObservation {
  let drafts = 0;
  let installedElnCalls = 0;
  const run: CmdRunner = (command, args) => {
    if (command === 'eln') installedElnCalls++;
    if (command === 'gh' && args[0] === 'pr' && args[1] === 'create') {
      if (args.includes('--draft') && args.includes('pr-guard:unmeasured')) drafts++;
      return { ok: true, out: 'https://github.com/example/project/pull/1' };
    }
    return { ok: true, out: '' };
  };
  const guard = () => guardNewPr({ files: ['src/example.ts'], seat: 'UX' },
    { status: 'unknown', reason: 'Synthetic inventory outage' });
  const manager = makePrManager(run, guard);
  // Three unknown reads are allowed before the fourth triggers an alert.
  for (let attempt = 0; attempt < 4; attempt++) {
    const result = manager.upsertPr({
      title: 'Synthetic PR', body: 'Synthetic change', branch: 'sim/guard-mail', base: 'main',
      worktreePath: process.cwd(), commitMessage: 'Synthetic change', seat: 'UX',
    });
    if (!result.ok) throw new Error(JSON.stringify(result));
  }
  const mailbox = defaultMsgStorePath();
  const store = existsSync(mailbox) ? openMsgStoreReadOnly(mailbox) : undefined;
  try {
    return {
      drafts,
      localAlerts: store?.list('OP').filter(mail => mail.from === 'UX' && mail.kind === 'alert'
        && mail.body.includes('Synthetic inventory outage')).length ?? 0,
      productionMailboxCreated: existsSync(join(prodInstanceRoot(), 'msg', 'messages.db')),
      installedElnCalls,
    };
  } finally {
    store?.close();
  }
}

if (import.meta.main) console.log(JSON.stringify(observeGuardMail()));
