// GOAL-ONE-50896-PROOF — Loop card senders survive single-card errors and reflect address-book alias updates on next mail
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { mailAddressesOverrideFile } from '../../../kit/mail-door/addresses.js';
import { PACKAGE_ROOT } from '../../../kit/mail-route/system-senders.js';
import { isLiveCoordQuestion } from '../../../tui/coord-question-lane.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-ONE-50896-PROOF',
    title: 'Loop card senders survive single-card errors and reflect address-book alias updates on next mail',
    async run(ctx) {
      const dir = join(PACKAGE_ROOT, 'graphs/loop-agents');
      const lock = join(tmpdir(), `coord-senders-${createHash('sha256').update(dir).digest('hex')}.lock`);
      for (;;) {
        try { fs.mkdirSync(lock); break; }
        catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      }
      const tag = `${process.pid}-${ctx.seed}`;
      const cardFile = join(dir, `sim-goal-50896-card-${tag}.yaml`);
      const brokenFile = join(dir, `sim-goal-50896-broken-${tag}.yaml`);
      const cardAddr = `SIMCARD${process.pid}S${ctx.seed}`;
      const aliasAddr = `SIMALIAS${process.pid}S${ctx.seed}`;
      const overrideFile = mailAddressesOverrideFile();
      const hadOverride = overrideFile ? fs.existsSync(overrideFile) : false;
      const prevOverride = hadOverride ? fs.readFileSync(overrideFile, 'utf8') : null;
      const mail = (from: string) => ({ from, to: 'OP', kind: 'question' });

      try {
        if (!overrideFile) return simWorldFailure('missing-override-path', 'mailAddressesOverrideFile() returned empty');

        // 1) A single broken card (stat/read error) must not wipe out healthy cards.
        fs.writeFileSync(cardFile, `identity:\n  address: ${cardAddr}\n`);
        fs.symlinkSync(join(dir, `missing-target-${tag}.yaml`), brokenFile);
        if (!isLiveCoordQuestion(mail(cardAddr))) {
          return simWorldFailure('healthy-card-wiped-by-single-card-error', JSON.stringify({ cardAddr, brokenFile }));
        }
        fs.unlinkSync(brokenFile);

        // 2) Warm the card cache with the healthy card, then update the address book override without touching cards.
        if (!isLiveCoordQuestion(mail(cardAddr))) {
          return simWorldFailure('healthy-card-not-recognized', JSON.stringify({ cardAddr }));
        }
        fs.mkdirSync(dirname(overrideFile), { recursive: true });
        fs.writeFileSync(
          overrideFile,
          `addresses:\n  ${aliasAddr}:\n    forward: ${cardAddr}\n    guide: "use ${cardAddr}"\n`,
        );
        if (!isLiveCoordQuestion(mail(aliasAddr))) {
          return simWorldFailure('alias-update-not-visible-on-cache-hit', JSON.stringify({ aliasAddr, cardAddr }));
        }

        ctx.recorder.event('goal-one-50896-proof', { cardAddr, aliasAddr });
        return { ok: true };
      } finally {
        try { if (fs.existsSync(brokenFile) || fs.lstatSync(brokenFile)) fs.unlinkSync(brokenFile); } catch { /* ignore */ }
        try { if (fs.existsSync(cardFile)) fs.unlinkSync(cardFile); } catch { /* ignore */ }
        try {
          if (overrideFile) {
            if (prevOverride !== null) fs.writeFileSync(overrideFile, prevOverride);
            else if (fs.existsSync(overrideFile)) fs.unlinkSync(overrideFile);
          }
        } catch { /* ignore */ }
        fs.rmdirSync(lock);
      }
    },
  },
];
