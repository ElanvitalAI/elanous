// M4 (PLAN-rich-dev-feedback-multi-surface · 2026-05-13) — tool.diff
// renderer. Collapsible hunks with add/del/ctx tone — no Shiki yet
// (kept the PR scope tight; syntax highlighting can layer in a
// follow-up once we know the bundle-size budget). Block id stamped
// on the wrapper so the inspector can trace envelope → DOM.

'use client';

import { useState } from 'react';
import { cn } from '@/lib/utils';
import type { ChatBlock } from '@/lib/chat-runtime';

type Block = Extract<ChatBlock, { kind: 'tool_diff' }>;
type HunkLine = Block['hunks'][number]['lines'][number];

const LINE_TONE: Record<HunkLine['kind'], string> = {
  add: 'bg-emerald-500/10 text-emerald-300',
  del: 'bg-rose-500/10 text-rose-300',
  ctx: 'text-muted-foreground',
};

const LINE_GLYPH: Record<HunkLine['kind'], string> = {
  add: '+',
  del: '-',
  ctx: ' ',
};

// The desktop review card shows the first three changed lines in patch order.
const PREVIEW_LINES = 3;

function diffSummary(block: Block) {
  let adds = 0;
  let dels = 0;
  const lines: HunkLine[] = [];
  for (const hunk of block.hunks) {
    for (const line of hunk.lines) {
      if (line.kind === 'ctx') continue;
      if (line.kind === 'add') adds += 1;
      else dels += 1;
      if (lines.length < PREVIEW_LINES) lines.push(line);
    }
  }
  return { adds, dels, lines };
}

function DiffLine({ line, truncate = false }: { line: HunkLine; truncate?: boolean }) {
  return (
    <div data-elanous-line-kind={line.kind}
      className={cn('flex items-baseline px-2 py-px', LINE_TONE[line.kind])}>
      <span aria-hidden="true" className="w-3 shrink-0 select-none">{LINE_GLYPH[line.kind]}</span>
      <span className={cn('flex-1', truncate && 'truncate whitespace-pre')}>{line.text}</span>
    </div>
  );
}

export function DiffBlock({ block, preview = false }: { block: Block; preview?: boolean }) {
  const [open, setOpen] = useState(false);
  const { adds, dels, lines } = diffSummary(block);
  const hunkCount = block.hunks.length;
  return (
    <div
      data-elanous-block-kind="tool_diff"
      data-elanous-block-id={block.blockId}
      data-elanous-file-path={block.filePath}
      className="rounded border border-border bg-muted/20 px-2 py-1 text-xs font-mono"
    >
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 text-left"
      >
        <span aria-hidden="true">⌥</span>
        <span className="font-semibold truncate">{block.filePath}</span>
        {block.language && (
          <span className="text-[10px] text-muted-foreground">
            ·{block.language}
          </span>
        )}
        <span className="ml-auto flex items-center gap-1.5 text-[10px]">
          {adds > 0 && (
            <span className="text-emerald-300">+{adds}</span>
          )}
          {dels > 0 && (
            <span className="text-rose-300">-{dels}</span>
          )}
          <span className="text-muted-foreground">
            {hunkCount} hunk{hunkCount === 1 ? '' : 's'}
          </span>
          <span aria-hidden="true" className="text-muted-foreground">
            {open ? '▾' : '▸'}
          </span>
        </span>
      </button>
      {!open && preview && lines.length > 0 && (
        <div data-elanous-diff-preview="" className="mt-1 overflow-hidden rounded bg-background/40 text-[11px]">
          {lines.map((line, index) => <DiffLine key={index} line={line} truncate />)}
        </div>
      )}
      {open && (
        <div className="mt-1 overflow-x-auto rounded bg-background/40">
          {block.hunks.map((hunk, hi) => (
            <div
              key={hi}
              data-elanous-hunk-index={hi}
              className="border-t border-border/40 first:border-t-0"
            >
              <div className="px-2 py-0.5 text-[10px] text-muted-foreground bg-muted/30">
                @@ -{hunk.oldStart},{hunk.oldLines} +{hunk.newStart},
                {hunk.newLines} @@
              </div>
              <pre className="m-0 whitespace-pre p-0 text-[11px] leading-tight">
                {hunk.lines.map((line, index) => <DiffLine key={index} line={line} />)}
              </pre>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
