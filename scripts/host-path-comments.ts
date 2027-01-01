import ts from 'typescript';

/** Mask comments without moving offsets or hiding quoted paths. */
export function maskHostPathComments(source: string, file: string): string {
  const powershell = /\.(?:ps1|psm1|psd1)$/i.test(file);
  const hash = powershell || /\.(?:sh|bash|zsh|py|ya?ml|toml)$/i.test(file) || /(?:^|\/)(?:Dockerfile|Makefile)$/i.test(file);
  const chars = source.split('');
  if (/\.[cm]?[jt]sx?$/i.test(file)) {
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true,
      /\.[jt]sx$/i.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const mask = (ranges: readonly ts.CommentRange[] | undefined) => {
      for (const range of ranges ?? []) for (let i = range.pos; i < range.end; i++) {
        if (source[i] !== '\n' && source[i] !== '\r') chars[i] = ' ';
      }
    };
    const visit = (node: ts.Node) => {
      mask(ts.getLeadingCommentRanges(source, node.pos));
      mask(ts.getTrailingCommentRanges(source, node.end));
      for (const child of node.getChildren(tree)) visit(child);
    };
    visit(tree);
    return chars.join('');
  }
  let quote = '';
  let block = false;
  let line = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!;
    const next = source[i + 1];
    if (line) {
      if (c === '\n') line = false;
      else chars[i] = ' ';
      continue;
    }
    if (block) {
      if ((powershell && c === '#' && next === '>') || (!powershell && c === '*' && next === '/')) { chars[i] = chars[++i] = ' '; block = false; }
      else if (c !== '\n' && c !== '\r') chars[i] = ' ';
      continue;
    }
    if (quote) {
      if ((powershell && c === '`' && quote === '"') || (!powershell && c === '\\' && quote !== "'")) { i++; continue; }
      if (powershell && c === quote && next === quote) { i++; continue; }
      if (c === quote) quote = '';
      continue;
    }
    if (powershell && c === '`') { i++; continue; }
    if (c === "'" || c === '"' || (!hash && c === '`')) { quote = c; continue; }
    if (powershell && c === '<' && next === '#') { chars[i] = chars[++i] = ' '; block = true; continue; }
    if (!hash && c === '/' && next === '*') { chars[i] = chars[++i] = ' '; block = true; continue; }
    if (!hash && c === '/' && next === '/') { chars[i] = chars[++i] = ' '; line = true; continue; }
    if (hash && c === '#' && (powershell || i === 0 || /[\s;]/.test(source[i - 1]!))) { chars[i] = ' '; line = true; }
  }
  return chars.join('');
}

export function isHostPathDocumentation(file: string): boolean {
  return /\.(?:md|mdx|markdown|rst|adoc|txt)$/i.test(file);
}
