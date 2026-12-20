export const NON_PRINTING = /[\p{Cf}\u0000-\u0008\u000b-\u001f\u007f]/gu;

function typstString(value: string): string {
  return JSON.stringify(value.replace(NON_PRINTING, ''));
}

export function reportTypst(title: string, markdown: string): string {
  // Only callbacks emit Typst expressions. Keep Markdown leaves quoted, including
  // code (whose text fragments must concatenate as strings before raw()).
  const content = (children: string) => `([]${children.replaceAll('\n', ' + " "')})`;
  const blocks = Bun.markdown.render(markdown, {
    text: value => ` + ${typstString(value)}`,
    paragraph: body => ` + block(${content(body)})`,
    heading: (body, { level }) => ` + heading(level: ${level}, ${content(body)})`,
    strong: body => ` + strong(${content(body)})`,
    emphasis: body => ` + emph(${content(body)})`,
    strikethrough: body => ` + strike(${content(body)})`,
    link: (body, { href }) => /^(https?:\/\/|mailto:)/i.test(href)
      ? ` + link(${typstString(href)}, underline(${content(body)}))` : body,
    codespan: body => ` + raw(""${body})`,
    code: body => ` + raw(block: true, ""${body})`,
    blockquote: body => ` + quote(block: true, ${content(body)})`,
    listItem: body => `${content(body)},`,
    list: (items, meta) => meta.ordered
      ? ` + enum(start: ${meta.start ?? 1}, ${items})` : ` + list(${items})`,
    hr: () => ' + line(length: 100%)',
  }, { noHtmlBlocks: true, noHtmlSpans: true });
  return [
    '#set page(paper: "a4", margin: 24mm)',
    '#set text(font: ("NanumGothic", "Nanum Gothic", "Apple SD Gothic Neo", "Noto Sans CJK KR", "DejaVu Sans"), size: 11pt)',
    `#align(center + horizon, text(size: 26pt, weight: "bold", ${typstString(title)}))`,
    '#pagebreak()',
    `#${content(blocks)}`,
  ].join('\n');
}
