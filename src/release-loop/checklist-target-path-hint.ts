export interface TargetPathHintLine {
  readonly fragments: readonly string[];
  readonly labelMissing: boolean;
}

/** Parse the first declared target-path line shared by checklist storage and ask preflight. */
export function parseTargetPathHintLine(text: string): TargetPathHintLine {
  const firstLine = text.split(/\r?\n/).find((line) => line.trim() !== '');
  if (firstLine === undefined) return { fragments: [], labelMissing: true };
  const match = /^\s*(?:대상\s*경로|target\s*paths?)\s*[:：]\s*(.*)$/i.exec(firstLine);
  if (!match) return { fragments: [], labelMissing: true };
  return { fragments: match[1]!.split(/[·,;]/), labelMissing: false };
}

/** The checklist title's declared target paths (backticks stripped) — moved verbatim from checklist.ts (re-exported there). */
export function parseChecklistTargetPaths(text: string): string[] {
  return parseTargetPathHintLine(text).fragments.map((fragment) => fragment.trim().replace(/^`+|`+$/g, ''));
}
