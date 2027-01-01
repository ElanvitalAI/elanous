// HQ-DOOR-PAGE — the one page before the door opens: the company sign-in, then the finger. No outside file, no inline script, nothing about who may come in.
export const DOOR_PAGE = `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>Elanous Design</title>
<style>
:root{color-scheme:light dark;--ink:#191f28;--soft:#6b7684;--back:#fff;--press:#3182f6}
@media(prefers-color-scheme:dark){:root{--ink:#f2f4f6;--soft:#9ea6b0;--back:#17171c}}
body{margin:0;min-height:100dvh;display:grid;place-items:center;background:var(--back);color:var(--ink);font:17px/1.5 Pretendard,-apple-system,system-ui,sans-serif;word-break:keep-all}
main{width:min(22rem,calc(100vw - 48px))}h1{font-size:26px;line-height:1.35;margin:0 0 8px}p{margin:0 0 24px;color:var(--soft)}
button{width:100%;min-height:54px;border:0;border-radius:14px;background:var(--press);color:#fff;font:600 19px/1.2 Pretendard,-apple-system,system-ui,sans-serif;cursor:pointer}
button.soft{margin-top:10px;background:transparent;color:var(--press)}button:disabled{opacity:.5}button:focus-visible{outline:3px solid var(--ink);outline-offset:2px}#say{min-height:3em;margin:16px 0 0;color:var(--ink)}
</style><main><h1 id="title">Elanous Design</h1><p id="line"></p><button id="go" hidden></button><button id="copy" class="soft" hidden></button><button id="here" class="soft" hidden></button><button id="near" class="soft" hidden></button><p id="say" role="status"></p></main><script src="/door.js"></script></html>`;

export const DOOR_SCRIPT = `'use strict';
// The same answers as src/members/app-window.ts, written out here: the installed form of Elanous renames and packs functions, so none is taken from its source
// at run time. page.test.ts compares the two.
const appWindow = (ua, home) => {
  const android = /Android/.test(ua), apple = !android && /iPhone|iPad|iPod|Macintosh/.test(ua);
  const named = /Telegram|KAKAOTALK|Instagram|FBAN|FBAV|FB_IAB|Line\\/|NAVER\\(|DaumApps|Twitter|TikTok|musical_ly|Snapchat|LinkedInApp|Slack|WhatsApp/i.test(ua);
  const nameless = apple && /AppleWebKit\\//.test(ua) && !/Safari\\//.test(ua);
  return { inside: !home && (named || nameless || (android && /; wv\\)/.test(ua))), browser: android ? 'Chrome' : apple ? 'Safari' : null };
};
const refusalName = (error) => { const name = error && typeof error === 'object' ? String(error.name ?? '') : ''; return /^[A-Za-z]{1,40}$/.test(name) ? name : 'unnamed'; };
const safariAddress = (to, browser) => (browser === 'Safari' && /^https:\\/\\//.test(to) ? 'x-safari-' + to : null);
const appWindowWords = (browser) => { const safari = browser !== 'Chrome', by = safari ? '사파리로' : '크롬으로'; return {
  title: '이 창에서는 지문이 안 돼요. ' + by + ' 열어 주세요.', line: '다른 앱 안에서 열린 창이에요. 주소를 복사해서 브라우저의 주소칸에 붙여 넣어도 돼요.', open: by + ' 열기', copy: '주소 복사',
  copied: '복사했어요. 브라우저의 주소칸에 붙여 넣어 주세요.', notCopied: '복사하지 못했어요. 이 창의 메뉴에서 브라우저로 열어 주세요.', here: '그래도 여기서 해 보기',
  maybe: '다른 앱 안에서 열린 창이면 지문이 안 돼요. 주소를 복사해서 ' + by + ' 열어 주세요.' }; };
// -- end of the shared answers
const one = (id) => document.getElementById(id), KEPT = 'hq-door-code';
const SAY = { 'device-code': 'QR이 끝났어요. 새 컴퓨터에서 QR을 새로 띄워 주세요.', account: '이 계정으로는 열 수 없어요. 회사 계정으로 다시 로그인해 주세요.', busy: '잠시 뒤에 다시 해 주세요.', server: '계정 서버가 대답하지 않아요. 잠시 뒤에 다시 해 주세요.',
  code: '새 기기용 링크가 끝났어요. 본부에서 새 링크를 받아 주세요.', late: '시간이 지났어요. 한 번 더 눌러 주세요.', again: '로그인한 지 오래되었어요. 다시 로그인해 주세요.', 'other-key': '이 기기는 아직 등록되지 않았어요. 본부에서 새 기기용 링크를 받아 주세요.',
  'no-device': '이 기기는 아직 연결되지 않았어요. 본부에서 받은 링크로 열어 주세요.', phone: '이 컴퓨터가 처음이면 휴대폰으로 QR을 찍어 여세요. 블루투스가 켜져 있어야 해요.', 'not-this': '아직 열리지 않았어요. 한 번 더 누르고 휴대폰을 고른 뒤, QR을 휴대폰으로 찍어 여세요. 두 기기 모두 블루투스가 켜져 있어야 해요. 안 되면 본부에서 받은 링크로 열어 주세요.',
  'not-here': '이 기기로 열지 못했어요. 처음 여는 기기라면 본부에서 받은 링크로 열어 주세요.',
  inside: '이 창에서는 지문을 쓸 수 없어요. Safari 같은 브라우저에서 열어 주세요.', NotAllowedError: '지문 확인이 취소됐거나 이 창에서 막혀 있어요. 다시 누르거나 Safari에서 열어 주세요.',
  keychain: '지문 등록이 취소됐거나 막혀 있어요. 설정 → 내 이름 → iCloud → 암호 및 키체인이 켜져 있는지 보고, Safari에서 다시 눌러 주세요.',
  InvalidStateError: '이 기기는 이미 등록되어 있어요. 링크 없이 이 주소를 그대로 열어 주세요.', 'no-finger': '지문이나 얼굴로 확인해야 열려요.', line: '연결이 끊겼어요. 다시 눌러 주세요.', none: '열지 못했어요. 다시 눌러 주세요.' };
const to64 = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
const from64 = (t) => Uint8Array.from(atob(t.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const say = (why) => { one('say').textContent = why ? SAY[why] || SAY.none : ''; };
const post = async (path, body) => (await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
// The code of a new device came behind the # of the link: no server saw it. It waits in this tab while the person signs in.
const sentBack = location.hash === '#near';
// The QR of a new computer inside the private network (src/auth/let-in.ts). Its code came behind the # too.
const LETS = 'hq-door-let', asksIn = /^#let=(hql_[A-Za-z0-9_-]{43})$/.exec(location.hash);
if (asksIn) sessionStorage.setItem(LETS, asksIn[1]);
const lets = sessionStorage.getItem(LETS);
const linked = /^#join=(hqj_[A-Za-z0-9_-]{43})$/.exec(location.hash);
if (linked) sessionStorage.setItem(KEPT, linked[1]);
const said = new URLSearchParams(location.search).get('no');
const code = lets ? null : sessionStorage.getItem(KEPT);
// The code stays behind the # until it is used: «open in Safari» of any window then takes it along. No server sees that part of an address.
const address = () => location.origin + '/' + (code && sessionStorage.getItem(KEPT) ? '#join=' + code : '');
history.replaceState(null, '', address());

// A window inside another app (Telegram, KakaoTalk) makes no passkey, and a code that was taken out of the address would be lost on the way to the real browser.
// Some such windows carry Safari's name and look like it in every other way. The silent form of the question tells them apart before anybody signs in:
// Safari keeps it waiting and shows nothing, a window that may not ask refuses it at once. It is taken back before the page shows its button.
let counting = 0;
const ua = navigator.userAgent, seen = appWindow(ua, navigator.standalone === true), phone = /iPhone|iPad|iPod/.test(ua), WORDS = appWindowWords(seen.browser);
const COMPASS = '텔레그램 같은 앱 안의 창에서는 지문이 안 돼요. 오른쪽 아래 나침반을 눌러 Safari로 여세요.';
let inside = seen.inside, quiet = false;
async function probe() {
  if (!phone || inside || !window.PublicKeyCredential || !navigator.credentials) return;
  const back = new AbortController(), end = setTimeout(() => back.abort(), 500);
  try { await navigator.credentials.get({ mediation: 'conditional', signal: back.signal, publicKey: { challenge: crypto.getRandomValues(new Uint8Array(32)), rpId: location.hostname, allowCredentials: [], userVerification: 'required' } }); }
  catch (why) { if (refusalName(why) === 'NotAllowedError' && !back.signal.aborted) inside = quiet = true; }
  clearTimeout(end);
}
/** What kind of window this is, in letters only: for the door's log. */
const kind = () => (seen.inside ? 'named-app' : quiet ? 'app-with-safari-name' : navigator.standalone === true ? 'home' : phone ? 'safari' : 'other');
let tryHere = false;
function toBrowser(why) {
  clearInterval(counting); history.replaceState(null, '', address());
  const go = one('go'), copy = one('copy'), away = safariAddress(address(), seen.browser);
  copy.textContent = WORDS.copy; copy.hidden = false;
  copy.onclick = async () => { try { await navigator.clipboard.writeText(address()); one('say').textContent = WORDS.copied; } catch { one('say').textContent = WORDS.notCopied; } };
  if (!inside && !why) return;
  one('title').textContent = phone ? 'Safari에서 열어 주세요' : WORDS.title; one('line').textContent = phone ? COMPASS : WORDS.line;
  go.hidden = !away; go.disabled = false; go.textContent = WORDS.open; go.onclick = () => { location.href = away; };
  // The guess may be wrong: the person can still try here.
  const here = one('here'); here.textContent = WORDS.here; here.hidden = false;
  here.onclick = () => { tryHere = true; here.hidden = true; copy.hidden = true; say(); show().catch(() => say('line')); };
}

// The question is fetched before the press: a phone asks for the finger only right after one, and a slow line would use that moment up.
let asked = null, called = 0, focused = null, active = null;
/** Written down in the very moment the phone is asked. */
const calling = () => { called = Date.now(); focused = document.hasFocus(); active = navigator.userActivation ? navigator.userActivation.isActive : null; };
function prepare() {
  const mine = asked = { at: Date.now(), ask: post('/door/ask', lets ? { letIn: lets } : code ? { join: code } : {}), ready: null };
  mine.ask.then((ask) => { mine.ready = ask; if (asked === mine && ask.reason === 'code') { sessionStorage.removeItem(KEPT); say('code'); } }, () => { if (asked === mine) asked = null; });
}
async function finger() {
  if (!asked || Date.now() - asked.at > 50000) prepare();
  const mine = asked, ask = mine.ready || await mine.ask;
  asked = null;
  if (!ask.ok) { if (ask.reason === 'code') sessionStorage.removeItem(KEPT); throw ask.reason; }
  const challenge = from64(ask.question);
  if (!window.PublicKeyCredential || !navigator.credentials) throw new DOMException('', 'NoPasskeys');
  let done;
  calling();
  if (code) {
    const made = await navigator.credentials.create({ publicKey: { challenge, rp: { id: ask.host, name: 'Elanous HQ' }, user: { id: crypto.getRandomValues(new Uint8Array(16)), name: 'Elanous HQ', displayName: 'Elanous HQ' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }], attestation: 'none', excludeCredentials: ask.keys.map((id) => ({ type: 'public-key', id: from64(id) })),
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' } } });
    done = await post('/door/join', { code, name: /iPhone|iPad|Macintosh|Windows|Android/.exec(navigator.userAgent)?.[0], passkey: { client: to64(made.response.clientDataJSON), data: to64(made.response.getAuthenticatorData()) } });
    if (done.ok) { sessionStorage.removeItem(KEPT); history.replaceState(null, '', '/'); }
  } else {
    const by = await navigator.credentials.get({ publicKey: { challenge, rpId: ask.host, userVerification: 'required', allowCredentials: ask.keys.map((id) => ({ type: 'public-key', id: from64(id) })) } });
    done = await post(lets ? '/door/let-in' : '/door/finger', { ...(lets ? { code: lets } : {}), passkey: { id: by.id, client: to64(by.response.clientDataJSON), data: to64(by.response.authenticatorData), signature: to64(by.response.signature) } });
  }
  if (!done.ok) { if (done.reason === 'device-code') sessionStorage.removeItem(LETS); throw done.reason; }
  if (lets) { sessionStorage.removeItem(LETS); clearInterval(counting); one('go').hidden = true; one('title').textContent = '열어 줬어요'; one('line').textContent = done.name + '에서 본부가 저절로 열려요. 이 화면은 닫아도 돼요.'; one('say').textContent = ''; return; }
  location.replace(done.to);
}
// The direct road: inside his private network the headquarters itself sees which device calls, and a device of his own needs no finger. The first time the
// headquarters sends the browser back here (#near) as the sign that the road is open; only then it is kept, and from then on this page goes there by itself.
// One try a visit: it is noted before the browser leaves, because «back» from a dead address does not always end here. Whoever comes again in this tab
// within three minutes (Tailscale is off) finds the finger page.
const NEAR = 'hq-door-near', TRYING = 'hq-door-trying', STAY = 'hq-door-stay', STAYS = 180000, came = performance.getEntriesByType('navigation')[0], returned = !!came && came.type === 'back_forward';
const nearOf = (kept) => (kept && /^https:\\/\\/[a-z0-9.-]+(?::\\d+)?\\/app\\/hq\\/#go$/.test(kept) ? kept : null);
if (returned) sessionStorage.setItem(STAY, String(Date.now()));
if (sentBack) {
  const opened = nearOf(sessionStorage.getItem(TRYING)); // without a press in this very tab a link with #near says nothing
  if (opened && !returned) localStorage.setItem(NEAR, opened);
  sessionStorage.removeItem(TRYING);
}
const near = () => nearOf(localStorage.getItem(NEAR));
const goesNear = () => !code && !lets && !said && !(Date.now() - Number(sessionStorage.getItem(STAY)) < STAYS) && near();
/** The headquarters need not send a browser back that it has sent back once. */
const known = (to) => to.replace(/#go$/, '#in');
function goNear(to) {
  one('title').textContent = '본부로 바로 가고 있어요'; one('line').textContent = '안 열리면 Tailscale이 켜져 있는지 봐 주세요. 이 주소를 바로 한 번 더 열면 지문으로 열 수 있어요.'; one('go').hidden = true;
  location.href = to;
}
// A link for a new device opened over this very page changes only what stands behind the #.
addEventListener('hashchange', () => { if (/^#(join|let)=/.test(location.hash)) location.reload(); });
addEventListener('pageshow', (event) => { if (!event.persisted) return; sessionStorage.setItem(STAY, String(Date.now())); show().catch(() => say('line')); });
async function show() {
  clearInterval(counting);
  if (inside && !tryHere) return toBrowser();
  const now = await (await fetch('/door/state')).json(), go = one('go');
  if (now.step === 'open' && !code && !lets) return location.replace('/app/design/link/');
  const first = now.step === 'sign-in', road = code || lets ? null : now.near || near(), direct = one('near');
  direct.hidden = !road; direct.textContent = 'Tailscale이 켜진 내 기기라면 바로 열기';
  direct.onclick = () => { sessionStorage.removeItem(STAY); if (near()) goNear(known(road)); else { sessionStorage.setItem(TRYING, road); goNear(road); } };
  // Nobody has a finger here yet, and this device brought no link: a finger button could only fail.
  if (now.step === 'no-device' && !code) { one('title').textContent = '새 기기예요'; one('line').textContent = SAY['no-device']; go.hidden = true; return; }
  one('title').textContent = first ? '엘라누스 디자인' : code ? '이 기기를 등록할게요' : '지문으로 열어 주세요';
  one('line').textContent = first ? '회사 계정으로 로그인한 뒤 지문으로 엽니다.' : code ? '지문을 한 번 대면 다음부터 이 기기로 열 수 있어요.' : '본인인지 한 번만 확인할게요.' + (phone ? '' : ' ' + SAY.phone);
  go.textContent = first ? '회사 계정으로 로그인' : code ? '지문 등록하고 열기' : '지문으로 열기';
  go.hidden = false; go.disabled = false;
  if (lets && !first) {
    const asks = await post('/door/new-device', { code: lets });
    if (!asks.ok) { go.hidden = true; if (asks.reason === 'device-code') sessionStorage.removeItem(LETS); one('title').textContent = '새 컴퓨터'; one('line').textContent = SAY[asks.reason] || SAY.none; return; }
    one('title').textContent = asks.name + (asks.system ? ' (' + asks.system + ')' : '') + '에서 본부를 열게 할까요?';
    one('line').textContent = '그 컴퓨터 화면의 숫자도 ' + asks.number + ' 인가요? 다르면 누르지 마세요.'; go.textContent = asks.number + ' 맞아요. 지문으로 허락';
  }
  if (!first) prepare();
  if (now.left !== undefined) {
    const end = Date.now() + now.left, text = one('line').textContent;
    const tick = () => {
      const s = Math.ceil((end - Date.now()) / 1000);
      if (!go.disabled && s > 0 && (!asked || Date.now() - asked.at > 40000)) prepare();
      if (s > 0) one('line').textContent = text + ' ' + Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0') + ' 안에 눌러 주세요.';
      else if (!go.disabled) { clearInterval(counting); say('again'); show().catch(() => say('line')); } // a finger that is being asked is not interrupted
    };
    tick(); counting = setInterval(tick, 1000); // wait-reason: the person sees how long the sign-in still counts
  }
  go.onclick = async () => {
    if (first) { location.href = now.signIn; return; }
    go.disabled = true; say();
    try { await finger(); } catch (why) { go.disabled = false; if (why === 'sign-in') { say('again'); return show(); } failed(why); }
  };
}
/** What the phone says of itself, without a value of anybody: yes, no, or nothing when it does not tell. */
async function signs() {
  const can = async (ask) => { try { return await Promise.race([ask(), new Promise((no) => setTimeout(() => no(null), 1000))]); } catch { return null; } };
  const key = window.PublicKeyCredential;
  return { focus: focused, active, top: window.top === window, kind: kind(), finger: key ? await can(() => key.isUserVerifyingPlatformAuthenticatorAvailable()) : false,
    offered: key && key.isConditionalMediationAvailable ? await can(() => key.isConditionalMediationAvailable()) : null };
}
function failed(why) {
  if (typeof why === 'string') return say(why);
  const name = refusalName(why), ms = called ? Date.now() - called : 0;
  if (name === 'TypeError') return say('line');
  // Refused faster than a person can answer: nobody was asked, so this window may not ask at all.
  const unasked = name === 'NotAllowedError' && ms < 400;
  // The phone said no: its own word is shown and told to the door, so that nobody has to guess.
  say(name === 'NotAllowedError' ? (!code ? (phone ? 'not-here' : 'not-this') : phone ? 'keychain' : name) : SAY[name] ? name : 'inside');
  if (unasked) one('say').textContent = phone ? '' : WORDS.maybe; // the sentence about the compass stands above
  one('say').textContent = (one('say').textContent + ' (' + name + ')').trim();
  signs().then((more) => post('/door/failed', { name, join: !!code, inside, safari: /Safari\\//.test(ua), ms, ...more })).catch(() => undefined);
  // The next press finds its question ready, like the first one.
  prepare();
  if (unasked || code) toBrowser(unasked);
}
say(said);
if (goesNear()) { sessionStorage.setItem(STAY, String(Date.now())); goNear(known(near())); } else probe().then(show).catch(() => say('line'));
`;
