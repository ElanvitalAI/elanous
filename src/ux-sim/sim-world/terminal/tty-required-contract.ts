export interface TerminalInputCase {
  readonly input: 'interactive' | 'pipe' | 'unknown';
  readonly stdin: { readonly isTTY?: boolean };
  readonly expected: 'allow' | 'refuse';
}
