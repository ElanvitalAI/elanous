import * as ts from 'typescript';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** frontmatter 의 `sources:` 블록에서 경로들을 뽑는다(`- path` 형태). */
export function parseSources(text: string): string[] {
  const end = text.indexOf('\n---', 4);
  if (!text.startsWith('---\n') || end === -1) return [];
  const fm = text.slice(4, end);
  const idx = fm.indexOf('\nsources:');
  if (idx === -1) return [];
  const out: string[] = [];
  for (const line of fm.slice(idx + 1).split('\n').slice(1)) {
    const m = /^\s+-\s+(\S+)/.exec(line);
    if (!m) break;
    out.push(m[1]);
  }
  return out;
}


/** Use the PR work-item branch as its isolated, append-only review-record identity. */
export function ruleReviewFragmentPath(workItem: string): string {
  const key = workItem.trim();
  if (!key || key === '.' || key === '..') throw new Error('rule review work-item identity is empty or unsafe');
  return `.rules/reviews/${encodeURIComponent(key)}.md`;
}

function parseRuleReviewRecords(text: string): Array<{ rule: string; sources: string[] }> {
  const records: Array<{ rule: string; sources: string[] }> = [];
  for (const line of text.split('\n')) {
    const match = /^- rule: (\.rules\/[A-Za-z0-9._/-]+\.md) \| sources: ([^|]+) \| decision: .+$/.exec(line.trim());
    if (!match) continue;
    records.push({ rule: match[1]!, sources: match[2]!.split(',').map((source) => source.trim()).filter(Boolean) });
  }
  return records;
}


const DERIVED = new Set(['INDEX.md']);
export function ruleFiles(RULES: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.md') && !DERIVED.has(e.name) && !p.startsWith(join(RULES, 'reviews') + '/')) out.push(p);
    }
  };
  if (existsSync(RULES)) walk(RULES);
  return out.sort();
}


export const changedRules = {
  /** 시험 코드의 새 경계만 본다. provenance 는 같은 줄 또는 앞선 주석에 둔다. */
  numericGuardViolations: (
    addedLines: readonly string[],
  ): string[] => {
    const violations: string[] = [];
    type ViewedLine = { readonly source: string; readonly isContext: boolean; readonly code: string; readonly provenance: string };
    // NUMGUARD-CODE-ONLY — 금지 패턴은 «코드 토큰»에만 문다: TypeScript scanner(ts.createScanner)로
    // 블록 전체를 토큰화해 주석(SingleLine/MultiLineCommentTrivia)·문자열·템플릿 리터럴 안은 가린다.
    // #38845 오탐의 원인: 출처 주석이 toBeGreaterThan(-1) 문구를 닳아 RED. 손으로 짠 정규식 줄
    // 훑기(maskTemplate)는 삭제했다. 두 뷰: code(상한 검사 — 주석·문자열·템플릿 전부 가림) ⊕
    // provenance(출처 규칙 — 주석은 남기고 문자열·템플릿만 가림: 문자열 안 가짜 출처 배제는 그대로).
    // 템플릿·블록 주석의 줄 넘김은 스캐너가 블록 전체 텍스트(\u0000FILE: 마커 뒤의 줄들을 잇는다)에서
    // 자연히 이어받는다.
    const sourceComment = /(?:\/\/|\/\*)\s*(?:출처|근거|source)\s*[:：]\s*(?:#\d{4,}|R-[A-Z]+\d+[a-z]?|(?:docs|\.rules)\/|DECISION-|RFC-)/i;
    const scanBlockLines = (raw: ReadonlyArray<{ source: string; isContext: boolean }>): ViewedLine[] => {
      if (!raw.length) return [];
      const text = raw.map((entry) => entry.source).join('\n');
      const codeView = new Array<string>(text.length).fill(' ');
      const provenanceView = new Array<string>(text.length).fill(' ');
      const scanner = ts.createScanner(ts.ScriptTarget.Latest, /*skipTrivia*/ false, ts.LanguageVariant.Standard);
      scanner.setText(text);
      let cursor = 0;
      for (let kind = scanner.scan(); kind !== ts.SyntaxKind.EndOfFileToken; kind = scanner.scan()) {
        const end = scanner.getTokenEnd();
        if (end <= cursor) break;
        const comment = kind === ts.SyntaxKind.SingleLineCommentTrivia || kind === ts.SyntaxKind.MultiLineCommentTrivia;
        const literal = kind === ts.SyntaxKind.StringLiteral
          || kind === ts.SyntaxKind.NoSubstitutionTemplateLiteral
          || kind === ts.SyntaxKind.TemplateHead
          || kind === ts.SyntaxKind.TemplateMiddle
          || kind === ts.SyntaxKind.TemplateTail;
        for (let index = cursor; index < end; index += 1) {
          const char = text[index] ?? ' ';
          if (!comment && !literal) codeView[index] = char;
          if (!literal) provenanceView[index] = char;
        }
        cursor = end;
      }
      const viewed: ViewedLine[] = [];
      let offset = 0;
      for (const entry of raw) {
        viewed.push({
          source: entry.source,
          isContext: entry.isContext,
          code: codeView.slice(offset, offset + entry.source.length).join(''),
          provenance: provenanceView.slice(offset, offset + entry.source.length).join(''),
        });
        offset += entry.source.length + 1;
      }
      return viewed;
    };
    const blocks: ViewedLine[][] = [];
    let pending: Array<{ source: string; isContext: boolean }> = [];
    for (const line of addedLines) {
      if (line.startsWith('\u0000FILE:')) {
        blocks.push(scanBlockLines(pending));
        pending = [];
        continue;
      }
      pending.push({ source: line.startsWith('\u0001CTX:') ? line.slice('\u0001CTX:'.length) : line, isContext: line.startsWith('\u0001CTX:') });
    }
    blocks.push(scanBlockLines(pending));
    for (const blockLines of blocks) {
      const context: string[] = [];
      let simCliOptionsDepth = 0;
      let simCliAwaitingOptions = false;
      for (const entry of blockLines) {
      const sourceLine = entry.source;
      const isContext = entry.isContext;
      const codeLine = entry.code;
      const provenanceLine = entry.provenance;
      if (isContext) {
        context.push(sourceLine);
        if (context.length > 1) context.shift();
        continue;
      }
      let codeLineForBounds = codeLine;
      const optionRanges: Array<{ start: number; end: number }> = [];
      let optionsStart = simCliOptionsDepth > 0 ? 0 : -1;
      if (simCliOptionsDepth === 0 && simCliAwaitingOptions) {
        optionsStart = codeLine.search(/\S/);
        if (optionsStart < 0) optionsStart = -1;
        else if (codeLine[optionsStart] !== '{') {
          optionsStart = -1;
          simCliAwaitingOptions = false;
        } else simCliAwaitingOptions = false;
      }
      const simCliCall = /\bsimCli\s*\(/.exec(codeLine);
      if (simCliOptionsDepth === 0 && optionsStart < 0 && simCliCall) {
        const open = codeLine.indexOf('(', simCliCall.index);
        let parens = 0;
        let brackets = 0;
        let braces = 0;
        optionsStart = -1;
        for (let index = open + 1; index < codeLine.length; index += 1) {
          const char = codeLine[index];
          if (char === '(') parens += 1;
          else if (char === ')') parens -= 1;
          else if (char === '[') brackets += 1;
          else if (char === ']') brackets -= 1;
          else if (char === '{') braces += 1;
          else if (char === '}') braces -= 1;
          else if (char === ',' && parens === 0 && brackets === 0 && braces === 0) {
            optionsStart = index + 1;
            break;
          }
          if (parens < 0) break;
        }
        if (optionsStart >= 0) {
          while (/\s/.test(codeLine[optionsStart] ?? '')) optionsStart += 1;
          if (optionsStart >= codeLine.length) { simCliAwaitingOptions = true; optionsStart = -1; }
          else if (codeLine[optionsStart] !== '{') optionsStart = -1;
        }
      }
      if (simCliOptionsDepth > 0 || (optionsStart >= 0 && codeLine[optionsStart] === '{')) {
        let objectDepth = simCliOptionsDepth > 0 ? simCliOptionsDepth : 1;
        const scanFrom = simCliOptionsDepth > 0 ? 0 : optionsStart + 1;
        for (let index = scanFrom; index < codeLine.length && objectDepth > 0; index += 1) {
          if (objectDepth === 1) {
            const property = /^(?:timeoutMs|retryAttempts?)\s*:\s*\d[\d_]*/.exec(codeLine.slice(index));
            if (property && (index === scanFrom || /[,{\s]/.test(codeLine[index - 1] ?? ''))) {
              optionRanges.push({ start: index, end: index + property[0].length });
              index += property[0].length - 1;
              continue;
            }
          }
          if (codeLine[index] === '{') objectDepth += 1;
          else if (codeLine[index] === '}') objectDepth -= 1;
        }
        simCliOptionsDepth = objectDepth;
      }
      for (const range of optionRanges.reverse()) {
        codeLineForBounds = codeLineForBounds.slice(0, range.start) + codeLineForBounds.slice(range.end);
      }
      const bound = /\b(?:max(?:imum)?|min(?:imum)?|limit|timeout|threshold|budget|cap|ceiling|floor|files|lines|size|concurrency|retryAttempts?|attempts|attempt(?:Limit|Count)|retryCount|retries)[\w$]*\s*(?:=|:|<=|>=|<|>)\s*(?:\d[\d_]*(?:\s*[*/+-]\s*\d[\d_]*)*|\([^)]*\d[^)]*\))|\bexpect\s*\([^)]*(?:<=|>=|<|>)\s*\d[\d_]*|\bexpect\s*\(\s*\d[\d_]*\s*(?:<=|>=|<|>)\s*[\w$]+|\btoBe(?:LessThan|LessThanOrEqual|GreaterThan|GreaterThanOrEqual)\s*\(\s*[^)]*\d/i.test(codeLineForBounds);
      const adjacentSourceComment = context.at(-1);
      const hasAttachedSource = sourceComment.test(provenanceLine) || Boolean(adjacentSourceComment && /^\s*(?:\/\/|\/\*|\*)/.test(adjacentSourceComment) && sourceComment.test(adjacentSourceComment));
      if (bound && !hasAttachedSource) violations.push(`numeric-bound: ${sourceLine.trim()}`);
      context.push(sourceLine);
      if (context.length > 3) context.shift();
      }
    }
    return violations;
  },
  /** sources 가 바뀌었는데 현재 work-item 조각에 현재 내용 hash 재검토 기록이 없는 것 */
  unreviewedRules: (
    rules: ReadonlyArray<{ path: string; sources: readonly string[] }>,
    changed: ReadonlySet<string>,
    reviewPath: string,
    reviewText: string,
    sourceHashes: ReadonlyMap<string, string>,
  ): string[] =>
    rules
      .filter((r) => {
        const affectedSources = r.sources.map((source) => source.split('#')[0]!).filter((source) => changed.has(source));
        if (!affectedSources.length) return false;
        if (!reviewPath || !changed.has(reviewPath)) return true;
        const reviewedSources = parseRuleReviewRecords(reviewText)
          .filter((record) => record.rule === r.path).flatMap((record) => record.sources);
        return !affectedSources.every((source) => reviewedSources.includes(`${source}@${sourceHashes.get(source) ?? 'missing'}`));
      })
      .map((r) => `${reviewPath || '.rules/reviews/<work-item>.md (set ELANOUS_REVIEW_WORK_ITEM or GITHUB_HEAD_REF)'}: ${r.path}`),
  ruleReviewFragmentPath,
};

export function addedTestLines(diff: string) {
  const addedByFile = new Map<string, Set<number>>();
  let file = '';
  let testFile = false;
  let currentLine = 0;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ b/')) {
      file = line.slice(6);
      testFile = /(?:^test\/.*|\.test)\.tsx?$/.test(file);
    } else if (testFile && line.startsWith('@@')) {
      const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (hunk) currentLine = Number(hunk[1]);
    } else if (testFile && line.startsWith('+') && !line.startsWith('+++')) {
      const changed = addedByFile.get(file) ?? new Set<number>();
      changed.add(currentLine++);
      addedByFile.set(file, changed);
    } else if (testFile && line.startsWith(' ')) currentLine += 1;
  }
  return addedByFile;
}
