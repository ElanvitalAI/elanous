export { default } from 'remark-wiki-link';

export const WIKILINK_HREF = 'wikilink:';

// remark-wiki-link 설정 — permalink=원본 target 유지(lowercase/space 변환 안 함) →
// hrefTemplate 이 wikilink:<target> 로 만들고 a 렌더러가 클릭 네비.
export const WIKI_OPTS = {
  aliasDivider: '|',
  pageResolver: (name: string) => [name],
  hrefTemplate: (permalink: string) => `${WIKILINK_HREF}${encodeURIComponent(permalink)}`,
};
