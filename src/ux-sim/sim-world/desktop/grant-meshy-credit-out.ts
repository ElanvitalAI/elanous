import { realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { t } from '../../../../apps/desktop/src/booth-studio/booth-strings.js';
import { gen3dFallback } from '../../../../apps/desktop/src/booth-studio/gen3d-progress.js';
import { meshyEngine } from '../../../kit/atelier-gen3d/meshy.js';
import { runOnSeat, seatBadge } from '../../../kit/compute-grant/client.js';
import { meshyAdapter } from '../../../kit/compute-grant/providers.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { gen3d } from '../../../kit/studio-mcp/commands/gen3d.js';
import { createSeatGen3dRunner } from '../../../kit/studio-mcp/runner-seat.js';
import { FAKE_MESHY_JPEG, FAKE_MESHY_KEY, gen3dRecoveryFixture } from '../simkit/atelier-gen3d-recover.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRANT-MESHY-CREDIT-OUT',
  title: 'Class account credit refusal through both photo-to-3D clients',
  async run(ctx) {
    const failures: string[] = [];
    const f = gen3dRecoveryFixture();
    const check = (name: string, actual: unknown, expected: unknown) => {
      if (!f.secretFree(actual)) throw new Error('credential in response or audit');
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
    };
    try {
      const cwd = realpathSync(f.root);
      const seatsPath = join(cwd, 'seats.json');
      const image_path = join(cwd, 'chair.jpg');
      writeFileSync(image_path, FAKE_MESHY_JPEG);
      writeFileSync(seatsPath, JSON.stringify({ seats: [f.owner] }));
      let status = 402;
      let message = 'Insufficient credits on account';
      const adapter = meshyAdapter({
        now: f.now, sleep: async ms => f.advance(ms),
        fetch: async () => message === 'Insufficient balance' ? new Response(message, { status }) : Response.json({ message }, { status }),
      });
      const relay = makeGrantRelay({
        store: f.store, policy: () => f.policy, now: f.now, adapters: { meshy: adapter },
        peer: () => 'fixture', keyFor: async () => FAKE_MESHY_KEY, record: row => f.audit.push(row),
      });
      const fetch = (url: string, init?: RequestInit) => relay.handle(new Request(url, init));
      const before = await seatBadge(f.owner, fetch);
      check('active seat', before.ok, true);
      const run = () => runOnSeat(f.owner, f.job, f.input, fetch);
      const code = 'provider-credit-out';
      const en = 'Class credit ran out — ask your instructor.';
      const ko = '크레딧 부족(관리자에게 문의)';
      const first = await run();
      check('create', !first.ok && [first.status, first.code, first.message], [402, code, en]);
      message = 'Payment required';
      const engine = meshyEngine({ seatsPath, fetch, now: () => new Date(f.now()), outPath: () => join(cwd, 'model.glb') });
      const result = await engine.generate(FAKE_MESHY_JPEG, { refHeightM: 1 }, { signal: new AbortController().signal });
      const key = !result.ok && gen3dFallback(result.reason, 'wall', 'photo', result.line).key;
      const runner = createSeatGen3dRunner({ seatsPath, fetch, now: f.now });
      for (const locale of ['ko', 'en'] as const) {
        const sentence = locale === 'ko' ? ko : en;
        check('desktop ' + locale, key && t(locale, key), sentence);
        check('MCP ' + locale, await gen3d.run({ cwd, runner, locale }, { image_path }), { code, message: sentence });
      }
      status = 400;
      for (message of ['INSUFFICIENT CREDITS', 'Insufficient balance']) {
        const refusal = await run();
        check(message, !refusal.ok && refusal.code, code);
      }
      check('audit', f.audit.filter(r => r.grant === f.grant.id && r.seat === f.owner.seat && r.outcome === 'refused' && r.code === code && r.costMicros === 0).length, 6);
      message = 'Invalid image sentinel';
      const invalid = await run();
      check('bad input', !invalid.ok && [invalid.code, invalid.message.includes(message)], ['run-failed', false]);
      status = 429;
      message = 'Insufficient credits';
      const limited = await run();
      check('throttle', !limited.ok && limited.code, 'rate-limited');
      check('spent and held', [f.store.spent(f.grant.id), f.cost()], [0, 0]);
      check('badge', await seatBadge(f.owner, fetch), before);
      const small = f.store.createGrant({
        label: 'NURION', provider: f.spec.provider, secretRef: 'fixture', allow: [f.job],
        budgetMicros: f.price, perSeatMicros: f.price - 1, expiresAt: f.owner.until,
        runsPerHour: f.policy.defaults.runsPerSeatPerHour, concurrent: f.policy.defaults.concurrentPerSeat,
      });
      const seat = f.store.redeem(f.store.share(small.id, 1, null).code, 'fixture-small', 'NURION');
      if (!seat.ok) throw new Error(seat.refusal);
      const cap = await runOnSeat({ ...f.owner, token: seat.token }, f.job, f.input, fetch);
      check('seat share', !cap.ok && [cap.code, cap.message], ['seat-cap-reached', 'You have used your share of this credit.']);
      return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
    } finally { f.close(); }
  },
}];
