import shippedPack from '../../../../graphs/policies/desktop-browser.yaml';
import { parseOtpAutofill } from '../../../../apps/desktop/src/browser-otp.js';
import { pickRelayOtp } from '../../../../apps/desktop/src/browser-otp-relay.js';
import { parseRelayOtpEvent, type ReceivedRelayOtpEvent } from '../../../browser-shared/otp-relay.js';
import type { SimWorldScenario } from '../types.js';

const POLICY = parseOtpAutofill(shippedPack);

function parseSynthetic(raw: unknown, receivedAt: number): ReceivedRelayOtpEvent {
  const parsed = parseRelayOtpEvent(raw);
  if (!parsed) throw new Error(`invalid synthetic relay payload: ${JSON.stringify(raw)}`);
  return { ...parsed, receivedAt };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELAY-SITE-BOUND',
  title: 'Relay accepts three synthetic event shapes only for their bound site',
  async run(ctx) {
    const baseAt = 1_700_000_000_000 + ctx.seed * 1_000;
    const shortcut = parseSynthetic({
      source: 'ios-shortcut',
      text: 'Your code is 482913\n@bank.example #482913',
    }, baseAt + 1);
    const android = parseSynthetic({
      source: 'android',
      site: 'bank.example',
      text: '인증번호 [193847]',
    }, baseAt + 2);
    const mail = parseSynthetic({
      source: 'mail',
      site: 'bank.example',
      text: 'Verification code: 739104',
    }, baseAt + 3);
    const foreign = parseSynthetic({
      source: 'android',
      site: 'other.example',
      text: '인증번호 654321',
    }, baseAt + 4);
    const mismatchWebOtp = parseSynthetic({
      source: 'mail',
      site: 'bank.example',
      text: 'Verification code: 112233\n@other.example #112233',
    }, baseAt + 5);

    const hits = {
      shortcut: pickRelayOtp([shortcut], 'bank.example', POLICY),
      android: pickRelayOtp([android], 'bank.example', POLICY),
      mail: pickRelayOtp([mail], 'bank.example', POLICY),
      foreignRejected: pickRelayOtp([foreign], 'bank.example', POLICY),
      mismatchRejected: pickRelayOtp([mismatchWebOtp], 'bank.example', POLICY),
    };
    ctx.recorder.event('browser-otp.relay-site-bound', { synthetic: true, hits });

    if (hits.shortcut?.code !== '482913' || hits.shortcut.source !== 'ios-shortcut' || !hits.shortcut.bound) {
      return { ok: false, reason: 'shortcut event was not accepted for bound site', diff: JSON.stringify(hits.shortcut) };
    }
    if (hits.android?.code !== '193847' || hits.android.source !== 'android' || !hits.android.bound) {
      return { ok: false, reason: 'android event was not accepted for bound site', diff: JSON.stringify(hits.android) };
    }
    if (hits.mail?.code !== '739104' || hits.mail.source !== 'mail' || !hits.mail.bound) {
      return { ok: false, reason: 'mail event was not accepted for bound site', diff: JSON.stringify(hits.mail) };
    }
    if (hits.foreignRejected !== null || hits.mismatchRejected !== null) {
      return { ok: false, reason: 'code bound to another site was not rejected', diff: JSON.stringify(hits) };
    }
    return { ok: true };
  },
}];
