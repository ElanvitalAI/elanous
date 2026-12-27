/** Plain JavaScript only: this string is executed in the page, never parsed as TypeScript. */
export const PAGE_SIGN_IN_EVIDENCE_SCRIPT = `(() => {
  const anchors = Array.from(document.querySelectorAll('a[href]')).map((el) => String(el.href || '')).filter(Boolean);
  const controls = Array.from(document.querySelectorAll('a[href],button'));
  const own = (el) => {
    const href = String(el.href || '');
    if (!href) return true;
    try { return new URL(href, location.href).hostname === location.hostname; } catch (_) { return false; }
  };
  const signIn = controls.some((el) => own(el) && /(?:sign[\\s_-]*in|log[\\s_-]*in|login|로그인)/i.test(el.textContent || ''));
  const signOut = controls.some((el) => /(?:sign[\\s_-]*out|log[\\s_-]*out|logout|로그아웃)/i.test(el.textContent || '') || /(?:sign[\\s_-]*out|log[\\s_-]*out|logout)/i.test(String(el.href || '')));
  return { anchors, signIn, signOut };
})()`;
