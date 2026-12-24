import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createDirector } from '../../../kit/atelier-storyboard/director.js';
import { directorPolicy, pickBrain } from '../../../kit/atelier-storyboard/brain-codex.js';
import { memoryKeyStore } from '../../../kit/provider-pick/key-store.js';
import { parseShotlist, shots } from '../../../kit/atelier-storyboard/shotlist.js';
import type { SimWorldScenario } from '../types.js';

const brief = { goal: 'A product', seconds: 15, aspect: '9:16', photo: null, brand: null, locale: 'en' as const };
const providers = [{ provider: 'higgsfield', source: 'own-key' as const, rate: 0.2 }];
function answer(options: { wrongLength?: boolean; badCamera?: boolean; unknown?: boolean } = {}) {
  return JSON.stringify({ scenes: Array.from({ length: 3 }, (_, i) => ({ id: `s${i}`, shots: Array.from({ length: 2 }, (_, j) => ({
    id: `s${i}-${j}`, dur_s: options.wrongLength && i === 0 && j === 0 ? 1.5 : 2.5,
    camera: { move: options.badCamera && i === 0 && j === 0 ? 'impossible' : 'push-in', lens: '35mm', framing: 'wide' },
    action: 'reveal', vo: 'hello', prompt: 'Reveal the product', pick: { provider: options.unknown ? 'unknown-provider' : 'higgsfield', est_usd: 999 },
  })) })) });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-STORYBOARD-DIRECTOR-P2',
  title: 'Storyboard director validates and retries generated shotlists',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'director-p2-'));
    const failures: string[] = [];
    let serial = 0;
    async function direct(replies: string[], timeout = false, offered = providers) {
      const dir = join(root, `case-${serial++}`);
      // Each external CLI is a fixture; its only decisions are which supplied facts to return.
      const { mkdirSync } = await import('node:fs');
      mkdirSync(dir);
      const cli = join(dir, 'codex');
      const count = join(dir, 'count');
      const script = `#!/bin/sh\ncase "$*" in *'login status'*) echo 'Logged in using ChatGPT'; exit 0;; esac\nOUT=''\nwhile [ "$#" -gt 0 ]; do case "$1" in --output-last-message) OUT="$2"; shift 2;; *) shift;; esac; done\nN=0; [ ! -f '${count}' ] || N=$(cat '${count}'); N=$((N+1)); echo "$N" > '${count}'\n${timeout ? 'exec sleep 5' : `case "$N" in ${replies.map((r, i) => `${i + 1}) printf '%s' '${r}' > "$OUT";;`).join(' ')} *) printf '%s' '${replies.at(-1)}' > "$OUT";; esac`}\n`;
      writeFileSync(cli, script, { mode: 0o700 });
      const picked = await pickBrain({ keys: memoryKeyStore({}), seatsFile: join(dir, 'seats.json'), locale: 'en', env: { ...process.env, ELANOUS_BOOTH_CODEX_BIN: cli } });
      if (picked.status !== 'ready') throw Error(`brain ${picked.status}`);
      const policy = timeout ? { ...directorPolicy, timeout_s: 1 } : directorPolicy;
      const start = Date.now();
      const outcome = await createDirector({ brain: picked.brain, policy }).direct(brief, offered, new AbortController().signal);
      return { outcome, calls: existsSync(count) ? Number(readFileSync(count, 'utf8')) : 0, elapsed: Date.now() - start };
    }
    const rows = [
      { part: 'C1.8 Shotlist acceptance', event: async () => { const x = await direct([answer({ badCamera: true }), answer()]); return [x.outcome.status, x.calls, x.outcome.status === 'directed' && parseShotlist(x.outcome.board).ok]; }, expect: ['directed', 2, true] },
      { part: 'C1.9 Local cost calculation', event: async () => { const x = await direct([answer()]); return x.outcome.status === 'directed' ? shots(x.outcome.board).map(s => s.pick.est_usd) : x.outcome.status; }, expect: [0.8, 0.8, 0.8, 0.8, 0.8, 0.8] },
      { part: 'C1.10 Retry policy', event: async () => { const x = await direct([answer({ wrongLength: true })]); return [x.outcome.status, x.calls, 'attempts' in x.outcome ? x.outcome.attempts : -1]; }, expect: ['fallback', directorPolicy.max_attempts, directorPolicy.max_attempts] },
      { part: 'C1.11 Time policy', event: async () => { const x = await direct([answer()], true); return [x.outcome.status, x.outcome.status === 'fallback' ? x.outcome.reason : '', x.elapsed < 3000]; }, expect: ['fallback', 'timeout', true] },
      { part: 'E1.1 Retry after a wrong length', event: async () => { const x = await direct([answer({ wrongLength: true }), answer()]); return [x.outcome.status, x.calls, x.outcome.status === 'directed' ? x.outcome.attempts : -1, x.outcome.status === 'directed' && parseShotlist(x.outcome.board).ok]; }, expect: ['directed', 2, 2, true] },
      { part: 'E1.2 Fallback after two invalid answers', event: async () => { const x = await direct([answer({ wrongLength: true })]); return [x.outcome.status, x.calls, x.outcome.status === 'fallback' ? x.outcome.reason : '', x.outcome.status === 'fallback' && parseShotlist(x.outcome.board).ok, x.outcome.status === 'fallback' ? shots(x.outcome.board).map(s => s.action) : []]; }, expect: ['fallback', 2, 'invalid', true, ['reveal', 'turn', 'detail', 'feature', 'hero', 'logo']] },
      { part: 'E1.3 Unknown provider', event: async () => { const x = await direct([answer({ unknown: true })]); const y = await direct([answer({ unknown: true })], false, [{ provider: 'unknown-provider', source: 'own-key', rate: 0.2 }]); return [x.outcome.status, x.calls, x.outcome.status === 'fallback' ? x.outcome.reason : '', y.outcome.status, y.calls, y.outcome.status === 'fallback' ? y.outcome.reason : '']; }, expect: ['fallback', 2, 'invalid', 'fallback', 2, 'invalid'] },
    ];
    try {
      for (const row of rows) {
        try {
          const actual = await row.event();
          ctx.recorder.event('desktop.check', { part: row.part, expected: row.expect, observed: actual });
          if (JSON.stringify(actual) !== JSON.stringify(row.expect)) failures.push(`${row.part}: expected ${JSON.stringify(row.expect)}, observed ${JSON.stringify(actual)}`);
        } catch (e) { failures.push(`${row.part}: expected ${JSON.stringify(row.expect)}, observed error ${String(e)}`); }
      }
      if (failures.length) throw Error(failures.join('\u2028'));
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
