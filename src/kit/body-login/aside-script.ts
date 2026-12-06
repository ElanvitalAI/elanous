// kit/body-login/aside-script — the one Aside REPL run that approves a sign-in in the CEO's own signed-in browser.
// It opens the URL, picks the already-signed-in account (never types a password), presses a consent button from the policy list,
// and stops when the browser lands on the loopback callback. A page that needs a person (password · 2FA) ends the run with that page named.
import type { ApproveVerdict, BodyLoginPolicy } from './index.js';

export const ASIDE_RESULT_MARK = 'BODY-LOGIN-RESULT ';

export function asideApproveScript(v: { url: string; account: string | null; policy: BodyLoginPolicy }): string {
  const P = v.policy;
  const cfg = { url: v.url, account: v.account, buttons: P.browser.approveButtons, human: P.browser.humanMarkers, cb: P.callbackHosts, max: P.browser.maxSteps };
  return `
const BL = ${JSON.stringify(cfg)};
const blOut = (o) => console.log(${JSON.stringify(ASIDE_RESULT_MARK)} + JSON.stringify(o));
const blIsCb = (u) => { try { const x = new URL(u); return x.protocol === 'http:' && BL.cb.includes(x.hostname); } catch { return false; } };
let blSeen = null;
const blPage = await openTab(BL.url);
try { blPage.on('request', (r) => { try { if (blIsCb(r.url())) blSeen = r.url(); } catch {} }); } catch {}
let blRes = null;
let blIdle = 0;
const blTrace = [];
const blPops = {};
let blBase = new Set();
try { blBase = new Set((await listBrowserTabs()).map((t) => t.targetId)); } catch {}
try {
  for (let i = 0; i < BL.max * 3 && !blRes; i++) {
    if (blSeen) { blRes = { kind: 'callback', url: blSeen }; break; }
    if (blIsCb(blPage.url())) { blRes = { kind: 'callback', url: blPage.url() }; break; }
    // A provider sign-in may open as a popup (claude.ai «Continue with Google») — work the newest open popup first.
    let blCur = blPage;
    try {
      const fresh = (await listBrowserTabs()).filter((t) => !blBase.has(t.targetId));
      if (fresh.length) {
        const id = fresh[fresh.length - 1].targetId;
        if (!blPops[id]) { blPops[id] = await attachBrowserTab(id); try { blPops[id].on('request', (r) => { try { if (blIsCb(r.url())) blSeen = r.url(); } catch {} }); } catch {} }
        blCur = blPops[id];
      }
      for (const t of fresh) { if (blIsCb(t.url || '')) blSeen = t.url; }
    } catch {}
    if (blCur !== blPage && blIsCb(blCur.url())) { blRes = { kind: 'callback', url: blCur.url() }; break; }
    const sn = await snapshot(blCur, { interactive: true });
    const tree = sn.tree;
    const humanHit = BL.human.find((h) => tree.includes(h));
    if (humanHit) { blRes = { kind: 'human', detail: humanHit }; break; }
    const lines = tree.split('\\n').filter((l) => /\\[ref=/.test(l));
    const refOf = (l) => (l.match(/\\[ref=([^\\]]+)\\]/) || [])[1];
    let ref = null;
    if (/Choose an account|계정 선택|Use another account|다른 계정 사용/.test(tree)) {
      const acc = BL.account ? lines.filter((l) => l.toLowerCase().includes(BL.account.toLowerCase())) : [];
      if (acc.length !== 1) { blRes = { kind: 'ambiguous', detail: BL.account || '(no account given)' }; break; }
      ref = refOf(acc[0]);
    } else {
      for (const b of BL.buttons) {
        const l = lines.find((x) => /\\b(button|link)\\b/.test(x) && x.includes('"' + b + '"'));
        if (l) { ref = refOf(l); break; }
      }
    }
    if (!ref) {
      blIdle++;
      if (blIdle > BL.max) {
        const seen = lines.filter((x) => /\\b(button|link)\\b/.test(x)).map((x) => ((x.match(/"([^"]{1,40})"/) || [])[1] || '').trim()).filter(Boolean).slice(0, 6);
        blRes = { kind: 'human', detail: 'no known button on «' + (await blCur.title()) + '» (buttons: ' + seen.join(' | ') + ')' };
        break;
      }
      await sleep(1500);
      continue;
    }
    blIdle = 0;
    blTrace.push((blCur !== blPage ? 'popup:' : '') + (tree.match(/title: "([^"]{0,40})/) || [])[1] + ' → ' + ((lines.find((x) => x.includes('[ref=' + ref + ']')) || '').match(/"([^"]{1,30})/) || [])[1]);
    await blCur.locator(ref).click();
  }
  if (!blRes && blSeen) blRes = { kind: 'callback', url: blSeen };
  if (!blRes) blRes = { kind: 'human', detail: 'ran out of steps on «' + (await blPage.title()) + '» (steps: ' + blTrace.slice(-6).join(' ; ') + ')' };
} catch (e) {
  blRes = blSeen ? { kind: 'callback', url: blSeen } : { kind: 'human', detail: 'browser step threw: ' + String(e && e.message || e).slice(0, 160) };
}
try { await closeTab(blPage); } catch {}
blOut(blRes);
`;
}

/** Pure: read the REPL's printed verdict. Anything else (no Aside · not running) = unavailable. */
export function parseAsideResult(output: string, status: number | null): ApproveVerdict {
  const line = output.split('\n').reverse().find((l) => l.includes(ASIDE_RESULT_MARK));
  if (line) {
    try {
      const v = JSON.parse(line.slice(line.indexOf(ASIDE_RESULT_MARK) + ASIDE_RESULT_MARK.length)) as ApproveVerdict;
      if (v && (v.kind === 'callback' || v.kind === 'human' || v.kind === 'ambiguous')) return v;
    } catch { /* fall through */ }
  }
  const tail = output.trim().split('\n').slice(-2).join(' ').slice(0, 160) || `exit ${status ?? '?'}`;
  return { kind: 'unavailable', detail: `aside repl gave no verdict (${tail})` };
}
