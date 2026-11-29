// DEMO-1121-WEBCHAT-CITATION (JUD must ⓐ · #38941 r2) — ```elanous-citation``` blocks that a
// daemon tool appends to its answer output, mirroring the ```elanous-card``` convention
// (`elanous-card.ts` REL9p). The fence body is one JSON object:
//   { "quote": string, "sourceLabel": string, "url"?: string, "locator"?: string }
// — the same shape as ChatBlock's `citation` variant (chat-runtime.ts), so the two cannot
// drift: pushCitationBlocks() spreads this record into the block literal and TypeScript
// checks the match. Malformed or incomplete fences stay as ordinary markdown (fail-closed,
// same rule as elanous-card). The renderer (ChatMessage.tsx CitationBlockView) guards the
// url scheme — https/http only — so an unsafe url never becomes an anchor (JUD must ⓒ).

export interface ElanousCitationData {
  quote: string;
  sourceLabel: string;
  url?: string;
  locator?: string;
}

// 출처: #38941 elanous-card.ts REL9p 펜스 규격 그대로 미러(동일 정규식 — 마크다운 펜스 허용 폭).
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

function isCitationData(value: unknown): value is ElanousCitationData {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const citation = value as Record<string, unknown>;
  return typeof citation.quote === 'string' && citation.quote.length > 0
    && typeof citation.sourceLabel === 'string' && citation.sourceLabel.length > 0
    && (citation.url === undefined || typeof citation.url === 'string')
    && (citation.locator === undefined || typeof citation.locator === 'string');
}

/** Preserve all unrecognized or incomplete fences so they remain visible as ordinary markdown. */
export function extractCitationBlocks(text: string): { text: string; citations: ElanousCitationData[] } {
  const citations: ElanousCitationData[] = [];
  const kept: string[] = [];
  let keptFrom = 0;
  let open: { marker: string; start: number; bodyStart: number; isCitation: boolean } | undefined;

  for (const match of text.matchAll(/[^\r\n]*(?:\r?\n|$)/g)) {
    const line = match[0];
    if (!line) continue;
    const start = match.index;
    const content = line.replace(/\r?\n$/, '');

    if (!open) {
      const opening = content.match(FENCE_OPEN);
      if (opening && !(opening[1][0] === '`' && opening[2].includes('`'))) {
        open = {
          marker: opening[1],
          start,
          bodyStart: start + line.length,
          isCitation: /^elanous-citation[ \t]*$/.test(opening[2]),
        };
      }
      continue;
    }

    const closing = content.match(FENCE_CLOSE);
    if (!closing || closing[1][0] !== open.marker[0] || closing[1].length < open.marker.length) continue;

    if (open.isCitation) {
      try {
        const parsed: unknown = JSON.parse(text.slice(open.bodyStart, start));
        if (isCitationData(parsed)) {
          citations.push(parsed);
          kept.push(text.slice(keptFrom, open.start));
          keptFrom = start + line.length;
        }
      } catch {
        // Leave the entire original fence unchanged when its JSON is malformed.
      }
    }
    open = undefined;
  }
  kept.push(text.slice(keptFrom));
  return { text: kept.join(''), citations };
}

/** Citation fences found in a tool's raw output (string · `{ output }` · `{ text }` · MCP
 *  `{ content: [{ type: 'text', text }] }`). Same visitor as cardTextFromToolOutput — the
 *  chat pill never shows a tool's output text, so this is how a citation reaches the screen
 *  without depending on the model to copy it. */
export function citationBlocksFromToolOutput(rawOutput: unknown): ElanousCitationData[] {
  const texts: string[] = [];
  const visit = (value: unknown, depth: number): void => {
    if (typeof value === 'string') { texts.push(value); return; }
    if (depth > 2 || value === null || typeof value !== 'object') return;
    if (Array.isArray(value)) { for (const entry of value) visit(entry, depth + 1); return; }
    const record = value as Record<string, unknown>;
    for (const key of ['output', 'text', 'content', 'result']) if (key in record) visit(record[key], depth + 1);
  };
  visit(rawOutput, 0);
  return texts.flatMap((text) => extractCitationBlocks(text).citations);
}
