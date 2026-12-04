// SC1 «공유용 캡처»(beta) — 지금 화면을 가린 뒤 PNG 로 만들어 데몬에 올린다(티저·현장·보고용).
// 가림은 «그리기 전»에 한다: 화면 사본(DOM clone)의 마크업 «문자열 전체»(글자 ⊕ 속성)에 규칙을 건 뒤 그림으로 굽는다.
//   ① 이 기기의 실제 값(주소 host · 데몬 주소 · 연결 토큰)은 «글자 그대로» 지운다 — 패턴이 놓쳐도 남지 않게.
//   ② 내부 주소(사설·tailnet IP · *.ts.net · *.local · localhost:포트) · 토큰 모양 · 홈 경로 · 메일 · 계정 잔량/금액(Live 공개 가림 규칙).
//   ③ `data-share-hide` 가 붙은 요소(연결 줄 등)는 통째로 회색 칸으로 바꾼다.
// 결과 PNG 는 캔버스가 만든다(글자 메타 없음). 데몬이 받을 때 «그림 아닌» 덩어리를 한 번 더 걷는다(이중 방어).
//
// 텍스트/마크업 가림 코어는 만드는 쪽(src/share/public-mask.ts) 에 있다 — OP #125405: 루트 프로그램(ux-sim) 이
// 같은 마스커를 쓰면서 src → apps/pwa 역방향 import 로 루트 tsc 가 PWA paths 별칭을 끌어들이던 것을 바로잡는다.
// 여기(브라우저)는 재수출 + 화면 캡처(캔버스) 만 담는다.
export { maskShareText, maskShareMarkup, shareLiterals } from '../../../../src/share/public-mask';
import { maskShareMarkup } from '../../../../src/share/public-mask';

export interface ShareCaptureResult { blob: Blob; hits: number; width: number; height: number }

/** Browser only: clone the page, hide `[data-share-hide]`, mask, and paint to a PNG. */
export async function captureScreenToPng(literals: readonly string[]): Promise<ShareCaptureResult> {
  const width = Math.max(320, Math.round(window.innerWidth));
  const height = Math.max(320, Math.round(window.innerHeight));
  const clone = document.body.cloneNode(true) as HTMLElement;
  let hidden = 0;
  for (const el of Array.from(clone.querySelectorAll<HTMLElement>('[data-share-hide], [data-share-capture-ui]'))) {
    const box = document.createElement('span');
    box.setAttribute('style', 'display:inline-block;min-width:4em;height:1em;background:#9ca3af;border-radius:3px');
    el.replaceWith(box);
    hidden++;
  }
  for (const el of Array.from(clone.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea'))) {
    el.setAttribute('value', '');
    if (el.tagName === 'TEXTAREA') el.textContent = '';
  }
  let css = '';
  for (const sheet of Array.from(document.styleSheets)) {
    try { for (const rule of Array.from(sheet.cssRules)) css += `${rule.cssText}\n`; } catch { /* cross-origin sheet — skipped */ }
  }
  const body = new XMLSerializer().serializeToString(clone);
  const { markup, hits } = maskShareMarkup(body, literals);
  const htmlClass = document.documentElement.className.replace(/[^\w\s-]/g, '');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject width="100%" height="100%">`
    + `<div xmlns="http://www.w3.org/1999/xhtml" class="${htmlClass}" style="width:${width}px;height:${height}px;overflow:hidden">`
    + `<style>${css.replace(/<\/style/gi, '')}</style>${markup}</div></foreignObject></svg>`;
  const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  const img = new Image();
  await new Promise<void>((resolve, reject) => { img.onload = () => resolve(); img.onerror = () => reject(new Error('render-failed')); img.src = url; });
  const scale = Math.min(2, window.devicePixelRatio || 1);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no-canvas');
  ctx.fillStyle = getComputedStyle(document.body).backgroundColor || '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(scale, scale);
  ctx.drawImage(img, 0, 0);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('encode-failed');
  return { blob, hits: hits + hidden, width, height };
}
