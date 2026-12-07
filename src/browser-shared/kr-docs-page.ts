/** The public attachment link in the page, preferring the person's selected link. */
export const krDocsAttachmentExpression = `(() => {
  const isHangul = (value) => /\\.hwpx?(?:$|[?#\\s)])/i.test(value ?? '');
  const links = Array.from(document.querySelectorAll('a[href]')).filter((anchor) => {
    const href = anchor.getAttribute('href');
    if (!href || href.startsWith('#') || !/^https?:$/i.test(anchor.protocol)) return false;
    return isHangul(href) || isHangul(anchor.download) || isHangul(anchor.textContent?.trim());
  });
  const selection = globalThis.getSelection?.();
  const selected = selection?.rangeCount && !selection.isCollapsed
    ? links.find((anchor) => selection.getRangeAt(0).intersectsNode(anchor))
    : undefined;
  return (selected ?? links[0])?.href ?? '';
})()`;
