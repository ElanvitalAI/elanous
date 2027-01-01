import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runMacSignCheckCli } from '../../../../scripts/release-loop/desktop-mac-sign-check.js';
import { runMacSignCheckRehearsalProbe } from '../supervisors/rehearsal-mac-sign-check.js';
import type { SimWorldScenario } from '../types.js';

const id = 'OPEN-FINDINGS-CLOSED-REHEARSAL-MAC-SIGN-CHECK';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'A signing refusal reaches the rehearsal receipt',
  async run(ctx) {
    // The probe runs the real CLI and tickRelease; only machine commands and time are substituted.
    const result = await runMacSignCheckRehearsalProbe(ctx.universeRoot);
    const warnings = result.macRow?.warnings ?? [];
    if (!result.done || result.hardStop || result.ok || result.macRow?.exit !== 1 ||
        !warnings.some(w => w.includes('CSSMERR_TP_NOT_TRUSTED')) ||
        warnings.some(w => w.includes(result.secret))) {
      return { ok: false, reason: 'refusal-not-in-rehearsal-receipt', diff: JSON.stringify(result) };
    }

    // A missing vault input must refuse before touching the signing keychain.
    const dir = mkdtempSync(join(ctx.universeRoot, 'missing-sign-input-'));
    try {
      const receipt = join(dir, 'receipt.json');
      const commands: string[] = [];
      const code = await runMacSignCheckCli(receipt, {
        runInSession: async () => null,
        run: (command) => { commands.push(command); return { status: 1, stdout: '', stderr: '' }; },
        runInput: () => { commands.push('unlock'); return { status: 1 }; },
        log: () => {}, logError: () => {},
      });
      const failure = JSON.parse(readFileSync(receipt, 'utf8'));
      ctx.recorder.event('release.mac-sign-refusal', { row: result.macRow, missing: failure });
      if (code !== 1 || failure.outcome !== 'fail' || !failure.cause || commands.includes('security') || commands.includes('unlock')) {
        return { ok: false, reason: 'missing-sign-input-not-refused', diff: JSON.stringify({ code, failure, commands }) };
      }
      return { ok: true };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
