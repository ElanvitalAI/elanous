// A capability gate, not a semver guess: dev builds may share a version while
// only one contains the tool-enabled mission body. Unknown/old pads fail closed.
export const SUBAGENT_TOOLS_CAPABILITY = 'subagent-tools@1';
export function subagentPadRefusal(agent: string, pathEnv: string,
  probe: (script: string) => string | null): string | null {
  if (agent !== 'subagent') return null;
  const help = probe(`${pathEnv}\neln mission run --help 2>/dev/null`);
  return help?.includes(SUBAGENT_TOOLS_CAPABILITY) ? null
    : 'Pad build lacks subagent-tools@1; upgrade the installed eln before launching a subagent mission';
}
