/** Programs that only list or search: they open no file for the model to work from. */
const SEARCH_PROGRAMS: ReadonlySet<string> = new Set(['rg', 'grep', 'egrep', 'fgrep', 'find', 'fd', 'ls', 'tree', 'pwd', 'cd', 'which', 'echo', 'true']);

/**
 * TOOL-LOOP-SHELL-WORK-NOT-SEARCH: does this shell command only list or search files? Every step must (`cd src && rg --files | head`).
 * A pipe is judged by its first program. An unreadable command counts as work: the caller ends a turn on this answer.
 */
export function shellOnlySearches(command: unknown): boolean {
  const words = Array.isArray(command) ? command.filter((word): word is string => typeof word === 'string') : [];
  const text = typeof command === 'string' ? command : /^-\w*c$/.test(words[1] ?? '') ? words[2] ?? '' : words.join(' ');
  if (!text.trim()) return false;
  const steps = text.split(/&&|\|\||;|\n/).map(step => step.trim()).filter(Boolean);
  return steps.length > 0 && steps.every(step => {
    if (/\$\(|`|(?:^|\s)-(?:exec|execdir|ok|delete)\b|(?<![0-9&])>(?!&|\s*\/dev\/null)|\bxargs\b|\btee\b/.test(step)) return false;
    const program = step.split('|')[0]!.trim().split(/\s+/).find(word => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word));
    return program !== undefined && SEARCH_PROGRAMS.has(program.split('/').pop()!);
  });
}
