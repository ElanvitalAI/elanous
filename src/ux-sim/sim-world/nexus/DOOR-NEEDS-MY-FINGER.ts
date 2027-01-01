// One played door, seven attempts. The phone's chip and the door are played; the key store and proof verifier are real.
import assert from 'node:assert/strict';
import { askFinger, takeFinger, type FingerQuestion } from '../../../auth/finger-proof.js';
import { claimPhoneInvite, makePhoneInvite } from '../../../auth/phone-keys.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { fingerPhone } from './finger-phone.js';

const id = 'DOOR-NEEDS-MY-FINGER';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Only a fresh proof of the owner’s finger opens the door, once',
  async run(ctx) {
    try {
      const dir = ctx.universeRoot, now = Date.now(), owner = fingerPhone(), stranger = fingerPhone();
      const phone = claimPhoneInvite(makePhoneInvite({ dir, now }).code, 'owner', { dir, now, finger: owner.given.key });
      assert.ok(phone);
      const q: FingerQuestion = { kind: 'decision', id: 'door', answer: 'open', text: 'Open the door?' };
      const ask = () => askFinger(phone.phone.id, q, now);
      let opened = 0;
      const door = (proof: unknown, question = q, at = now) => {
        if (!takeFinger(phone.phone.id, question, proof, { dir, now: at })) return false;
        opened++; return true;
      };
      const forged = ask(), other = ask(), changed = ask(), late = ask(), fresh = ask();
      const yes = owner.yes(fresh);
      const results = [
        door(undefined),
        door({ number: forged.number, signature: 'not-a-signature' }),
        door(stranger.yes(other)),
        door(owner.yes(changed), { ...q, text: 'Open another door?' }),
        door(owner.yes(late), q, Date.parse(late.until)),
        door(yes),
        door(yes),
      ];
      assert.deepEqual(results, [false, false, false, false, false, true, false]);
      assert.equal(opened, 1);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), id); }
  },
}];
