// The pressable form of the phone link. Telegram and Mail make only http addresses pressable, so `elanous phone link` also prints
// this page on the address the phone will use. A device without the app goes on in its browser (apps/pwa/src/lib/device-connect.ts). The one-time code stands behind the #: a browser never sends that part, so neither
// this server nor a log sees it. One file, nothing from outside, nothing opened by itself, no word about whose computer it is.
import { createHash } from 'node:crypto';

export const PHONE_OPEN_PATH = '/phone/open';
const APP = 'elanous://connect?';

/** `link` is what the app takes; the page puts it together again. */
export function phoneOpenAddress(base: string, link: string): string {
  if (!link.startsWith(APP)) throw new Error('not a phone link');
  return `${new URL(base).origin}${PHONE_OPEN_PATH}#${link.slice(APP.length)}`;
}

const STYLE = `:root{color-scheme:light dark;--back:#FBFBFD;--ink:#1D2751;--muted:#5C6585;--button:#1D2751;--on:#F2F1EE;--soft:#F1F3F8}
@media (prefers-color-scheme:dark){:root{--back:#11141F;--ink:#F2F1EE;--muted:#A3ABC4;--button:#F2F1EE;--on:#1D2751;--soft:#232940}}
*{box-sizing:border-box}
body{margin:0;min-height:100svh;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px;background:var(--back);color:var(--ink);font:16px/1.5 -apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Noto Sans KR",sans-serif;text-align:center;word-break:keep-all}
main{width:100%;max-width:360px}
.mark{width:72px;height:72px}
.mark path{stroke-width:22}
.turn{fill:#E95047;stroke:#E95047}
.ink{fill:var(--ink);stroke:var(--ink)}
h1{margin:20px 0 28px;font-size:22px;line-height:1.35;font-weight:700}
a,button{display:block;width:100%;border:0;border-radius:14px;font:inherit;font-weight:600;text-decoration:none;cursor:pointer}
a{padding:17px;background:var(--button);color:var(--on);font-size:18px}
button,.second{margin-top:10px;padding:13px;background:var(--soft);color:var(--ink);font-size:16px}
p{margin:28px 0 0;color:var(--muted);font-size:14px}
p.time{margin-top:18px}
[hidden]{display:none}`;

const SCRIPT = `(function(){
var said=location.hash.slice(1);
history.replaceState(null,'',location.pathname);
var by=function(id){return document.getElementById(id)};
var good=/^[A-Za-z0-9%&=._~+*-]+$/.test(said),asked=new URLSearchParams(good?said:''),until=Number(asked.get('until'));
if(!good||!asked.get('host')||!(asked.get('code')||asked.get('token'))){by('title').textContent='링크를 다시 눌러 주세요';by('time').textContent='메시지에서 받은 링크를 한 번 더 누르면 이어집니다.';return}
var link='${APP}'+said;
var over=function(){by('title').textContent='시간이 지난 링크입니다';by('time').textContent='컴퓨터에서 새 링크를 받아 주세요.';by('open').hidden=by('help').hidden=true;by('open').removeAttribute('href');by('here').removeAttribute('href')};
if(until){var left=until*1000-Date.now();if(left<=0)return over();setTimeout(over,Math.min(left,2147483647))}
by('open').href=link;by('here').href='/app/#connect='+said;by('open').hidden=by('help').hidden=false;
by('copy').onclick=function(){
var done=function(){by('copy').textContent='복사했습니다. 엘라누스에서 붙여넣어 주세요'};
var old=function(){var box=document.createElement('textarea');box.value=link;document.body.appendChild(box);box.select();if(document.execCommand('copy'))done();box.remove()};
if(navigator.clipboard)navigator.clipboard.writeText(link).then(done,old);else old()};
})();`;

const PAGE = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>엘라누스</title><style>${STYLE}</style></head><body><main>
<svg class="mark" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" viewBox="150 150 724 724"><path d="M344.3 256.1 C366.5 260.0 388.9 263.8 410.5 270.4 C432.3 277.2 453.6 286.2 473.3 297.7 C493.6 309.5 512.4 323.9 529.0 340.6 C544.5 356.3 557.8 374.3 568.3 393.7 C579.2 414.1 587.2 436.0 591.6 458.7 C595.8 480.9 597.3 503.6 594.7 526.0 C592.1 548.9 582.5 570.2 570.9 590.0 C593.5 597.2 618.5 595.6 640.7 586.9 C663.4 578.0 683.4 562.7 698.8 543.7 C713.6 525.4 724.2 503.7 730.2 480.9 C736.5 457.3 738.0 432.5 734.8 408.3 C732.0 385.8 725.2 363.9 715.2 343.5 C704.8 322.0 690.8 302.4 674.3 285.3 C657.1 267.5 637.0 252.6 615.3 240.9 C594.6 229.9 572.4 221.7 549.6 216.7 C526.3 211.5 502.4 209.6 478.7 210.8 C454.8 212.0 431.0 216.3 408.3 223.8 C385.4 231.3 364.0 242.4 344.3 256.1Z" class="turn" stroke-width="22" stroke-linejoin="round"/><path d="M827.0 534.8 C812.5 552.2 798.1 569.6 781.5 585.0 C764.7 600.6 746.3 614.4 726.5 625.8 C706.1 637.5 684.2 646.6 661.5 652.6 C640.1 658.1 617.9 660.7 595.8 660.0 C572.7 659.3 549.8 655.1 527.9 647.7 C506.6 640.4 486.1 630.2 468.0 616.8 C449.5 603.1 436.0 584.1 424.6 564.2 C406.8 580.1 395.9 602.7 392.3 626.2 C388.6 650.3 392.0 675.2 400.7 698.0 C409.1 720.0 422.6 740.1 439.3 756.7 C456.7 773.9 477.4 787.6 500.0 797.0 C520.9 805.7 543.2 810.9 565.8 812.5 C589.6 814.1 613.6 811.9 636.7 806.1 C660.6 800.0 683.6 790.1 704.6 777.1 C724.6 764.8 742.7 749.6 758.5 732.3 C774.6 714.8 788.1 695.0 799.0 673.9 C809.9 652.6 818.0 629.8 822.9 606.4 C827.9 582.9 829.0 558.8 827.0 534.8Z" class="ink" stroke-width="22" stroke-linejoin="round"/><path d="M344.3 813.6 C336.5 792.3 328.6 771.1 323.5 749.1 C318.4 726.8 315.7 703.9 315.7 681.0 C315.7 657.5 318.8 634.0 325.0 611.4 C331.0 590.1 339.8 569.6 351.5 550.7 C363.6 531.1 378.7 513.2 396.1 498.1 C413.2 483.3 432.0 470.5 452.7 461.7 C473.9 452.7 497.1 450.1 520.1 450.4 C515.1 427.1 501.1 406.3 482.5 391.4 C463.5 376.2 440.2 366.6 416.2 362.8 C392.8 359.0 368.7 360.7 345.9 366.9 C322.3 373.3 300.1 384.4 280.7 399.2 C262.7 413.0 247.0 429.7 234.3 448.5 C221.0 468.3 210.9 490.2 204.4 513.1 C197.8 536.9 194.8 561.7 195.6 586.4 C196.4 609.9 200.3 633.2 207.4 655.5 C214.5 678.2 224.9 699.8 237.8 719.8 C250.9 739.9 266.5 758.3 284.3 774.2 C302.2 790.2 322.6 803.2 344.3 813.6Z" class="ink" stroke-width="22" stroke-linejoin="round"/></svg>
<h1 id="title">엘라누스에 연결할까요?</h1>
<a id="open" hidden>엘라누스에서 열기</a>
<div id="help" hidden><p>앱이 열리지 않으면 링크를 복사해 엘라누스에 붙여넣어 주세요.</p><button id="copy" type="button">링크 복사</button><a id="here" class="second">이 브라우저에서 쓰기</a></div>
<p class="time" id="time">10분이 지나면 새 링크가 필요합니다.</p>
</main><script>${SCRIPT}</script></body></html>`;

const only = (text: string): string => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;
const HEADERS = {
  'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY',
  'content-security-policy': `default-src 'none'; style-src ${only(STYLE)}; script-src ${only(SCRIPT)}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
};

/** The same page for everybody: it needs no key and says nothing. */
export function phoneOpenPage(req: Request): Response {
  return new Response(req.method === 'HEAD' ? null : PAGE, { headers: HEADERS });
}
