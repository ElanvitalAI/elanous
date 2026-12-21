// kit/body-login/aside-script — the one Aside REPL run that approves a sign-in in the CEO's own signed-in browser.
// It opens the URL, picks the already-signed-in account (never types a password), presses a consent button from the policy list,
// and stops when the browser lands on the loopback callback. A page that needs a person (password · 2FA) ends the run with that page named.
import type { ApproveVerdict, BodyLoginPolicy } from './index.js';

export const ASIDE_RESULT_MARK = 'BODY-LOGIN-RESULT ';

export function asideApproveScript(v: { url: string; account: string | null; policy: BodyLoginPolicy; pad: Buffer }): string {
  const P = v.policy;
  const cfg = { pad: Array.from(v.pad), hosts: [new URL(v.url).hostname, ...P.browser.autoHosts],
    signedOut: P.browser.signedOutMarkers, url: v.url, account: v.account, buttons: P.browser.approveButtons, human: P.browser.humanMarkers, cb: P.callbackHosts, max: P.browser.maxSteps };
  return `
const BL = ${JSON.stringify(cfg)};
// The REPL only has a console channel. Mask one ASCII URL with fresh random bytes from the private script.
const blOut = (o) => {
  let result = { kind: o.kind };
  if (o.kind === 'callback') {
    const u = new URL(o.url).href;
    result = u.length <= BL.pad.length ? { kind: 'callback', masked: Array.from(u, (c,i) => c.charCodeAt(0) ^ BL.pad[i]) } : { kind: 'human' };
  }
  console.log(${JSON.stringify(ASIDE_RESULT_MARK)} + JSON.stringify(result));
};
const blIsCb = (u) => { try { const x = new URL(u); return x.protocol === 'http:' && BL.cb.includes(x.hostname); } catch { return false; } };
let blSeen = null;
const blPage = await openTab(BL.url);
try { blPage.on('request', (r) => { try { if (blIsCb(r.url())) blSeen = r.url(); } catch {} }); } catch {}
let blRes = null;
let blIdle = 0;
// Only popups opened by our own tab can participate. Never attach to unrelated browser tabs.
let blPopup;
blPage.on('popup', (p) => {
  blPopup = p;
  p.on('request', (r) => { if (blIsCb(r.url())) blSeen = r.url(); });
});
try {
  for (let i = 0; i < BL.max * 3 && !blRes; i++) {
    if (blSeen) { blRes = { kind: 'callback', url: blSeen }; break; }
    if (blIsCb(blPage.url())) { blRes = { kind: 'callback', url: blPage.url() }; break; }
    // A provider sign-in may open as a popup (claude.ai «Continue with Google») — work the newest open popup first.
    const blCur = blPopup && !blPopup.isClosed() ? blPopup : blPage;
    if (blCur !== blPage && blIsCb(blCur.url())) { blRes = { kind: 'callback', url: blCur.url() }; break; }
    const here = new URL(blCur.url());
    if (here.protocol !== 'https:' || !BL.hosts.includes(here.hostname)) { blRes = { kind: 'human' }; break; }
    const sn = await snapshot(blCur, { interactive: true });
    const tree = sn.tree;
    if (BL.human.some(h => tree.toLowerCase().includes(h.toLowerCase())) ||
        await blCur.locator('input[type=password],input[autocomplete=one-time-code],iframe[src*="captcha" i],iframe[title*="captcha" i]').count()) {
      blRes = { kind: 'human' }; break;
    }
    if (BL.signedOut.some(m => tree.includes(m)) || await blCur.locator('input[type=email],input[autocomplete=username]').count()) {
      blRes = { kind: 'unavailable' }; break;
    }
    const emails = tree.toLowerCase().match(/[\\w.+-]+@[\\w.-]+/g) || [];
    const lines = tree.split('\\n').filter((l) => /\\[ref=/.test(l));
    const refOf = (l) => (l.match(/\\[ref=([^\\]]+)\\]/) || [])[1];
    let ref = null;
    if (/Choose an account|계정 선택|Use another account|다른 계정 사용/.test(tree)) {
      const acc = BL.account ? lines.filter((l) => (l.toLowerCase().match(/[\\w.+-]+@[\\w.-]+/g) || []).includes(BL.account.toLowerCase())) : [];
      if (acc.length !== 1) { blRes = { kind: 'ambiguous', detail: BL.account || '(no account given)' }; break; }
      ref = refOf(acc[0]);
    } else {
      if (emails.some(e => e !== BL.account.toLowerCase())) { blRes = { kind: 'ambiguous' }; break; }
      for (const b of BL.buttons) {
        const l = lines.find((x) => /\\b(button|link)\\b/.test(x) && x.includes('"' + b + '"'));
        if (l) { ref = refOf(l); break; }
      }
    }
    if (!ref) {
      blIdle++;
      if (blIdle > BL.max) {
        blRes = { kind: 'human' };
        break;
      }
      await sleep(1500);
      continue;
    }
    blIdle = 0;
    if (blCur.url() !== here.href) continue;
    await blCur.locator(ref).click();
  }
  if (!blRes && blSeen) blRes = { kind: 'callback', url: blSeen };
  if (!blRes) blRes = { kind: 'human' };
} catch {
  blRes = blSeen ? { kind: 'callback', url: blSeen } : { kind: 'human' };
}
try { await closeTab(blPage); } catch {}
blOut(blRes);
`;
}

/** Pure: read the REPL's printed verdict. Anything else (no Aside · not running) = unavailable. */
export function parseAsideResult(output: string, status: number | null, pad: Buffer): ApproveVerdict {
  const line = output.split('\n').reverse().find((l) => l.includes(ASIDE_RESULT_MARK));
  if (line) {
    try {
      const v = JSON.parse(line.slice(line.indexOf(ASIDE_RESULT_MARK) + ASIDE_RESULT_MARK.length));
      if (v.kind === 'callback' && status === 0) {
        if (pad && Array.isArray(v.masked) && v.masked.length <= pad.length &&
            v.masked.every((n: number) => Number.isInteger(n) && n >= 0 && n <= 255)) {
          return { kind: 'callback', url: v.masked.map((n: number, i: number) => String.fromCharCode(n ^ pad[i]!)).join('') };
        }
      }
      if (v.kind === 'human' || v.kind === 'ambiguous') return { kind: v.kind, detail: 'Verification required' };
    } catch { /* fall through */ }
  }
  return { kind: 'unavailable', detail: 'No matching Aside session' };
}
