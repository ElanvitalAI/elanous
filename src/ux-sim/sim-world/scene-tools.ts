// SCENE-TOOL-MISSING (12-22): graph/WEAVE-TEMPLATE-MD-OUTPUTS was green 5/5 on the HQ and red 0/5 on every remote host: they have
// no `typst`. desktop/WSL-DEV-TRIO reads the same without `pwsh`. A scene names the executables it runs on its pack row
// (`tools: [typst]`); a host without one measured nothing (infra-error «tool missing: typst»), so the run goes to another host.
// An undeclared scene gets the same answer only when it failed on an executable-not-found error AND that name is absent here.
// A scene whose tools are all present keeps its red.
export const TOOL_MISSING = 'tool missing: ';
/** `eln sim run`: every failing run lacked a tool — nothing was measured (sysexits EX_UNAVAILABLE). */
export const TOOL_MISSING_EXIT = 69;

const TOOL_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/u;
export type Which = (tool: string) => string | null;
const which: Which = tool => Bun.which(tool);

/** The pack row's `tools` value: undefined → []; anything malformed → null (the loader refuses the row). */
export function sceneToolsField(value: unknown): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.length || !value.every(tool => typeof tool === 'string' && TOOL_RE.test(tool))) return null;
  return [...new Set(value as string[])];
}

export function declaredToolsMissing(tools: unknown, find: Which = which): string | null {
  const missing = (sceneToolsField(tools) ?? []).filter(tool => !find(tool));
  return missing.length ? `${TOOL_MISSING}${missing.join(', ')}` : null;
}

// The failure must BE the error (from its first character): an error quoted inside a longer diff leaves the red.
const NOT_FOUND = [/^(?:\w*Error: )?Executable not found in \$PATH: "([^"]+)"/u, /^(?:\w*Error: )?spawn(?:Sync)? (\S+) ENOENT\b/u,
  /^(?:\S*sh: )?(?:line )?(?:\d+: )?([\w.+-]+): (?:command )?not found\s*$/u];
/** The executable an undeclared scene's failure names, when this host really lacks it. */
export function undeclaredToolMissing(text: string | null, find: Which = which): string | null {
  for (const pattern of NOT_FOUND) {
    const tool = pattern.exec(text ?? '')?.[1];
    if (tool && TOOL_RE.test(tool) && !find(tool)) return `${TOOL_MISSING}${tool}`;
  }
  return null;
}

/** The tools a run lacked when they are the only reason it is red: every failing row is infra-error for a missing tool. */
export function onlyToolsMissing(rows: readonly { readonly status: string; readonly verdicts: Readonly<Record<string, string>>; readonly firstDiff: string | null }[]): string | null {
  const failed = rows.filter(row => row.status === 'fail');
  const only = failed.length > 0 && failed.every(row => row.firstDiff?.startsWith(TOOL_MISSING)
    && Object.values(row.verdicts).length > 0 && Object.values(row.verdicts).every(verdict => verdict === 'infra-error'));
  return only ? [...new Set(failed.flatMap(row => row.firstDiff!.slice(TOOL_MISSING.length).split(', ')))].join(', ') : null;
}

/** The gate desk's reason for an evidence run that ended in TOOL_MISSING_EXIT: «infra …» re-queues it away from this host. */
export function toolMissingWhy(rc: number | null, output: string): string | null {
  return rc === TOOL_MISSING_EXIT ? `infra ${TOOL_MISSING}${/tool missing: ([\w.+, -]+)/u.exec(output)?.[1]?.trim() ?? '?'}` : null;
}
