// PAVILION-CHAT-ALLOW-LIST — once per app start, when the service answers, the app asks the installed Elanous to add the free
// Pavilion commands to its chat (`elanous mcp studio` · src/cli/mcp-studio.ts). The window does not wait for it.
export interface ChatConnectionDeps {
  /** The command server this app brings: the bundled one, or the source tree of a source run. */
  readonly server: () => { app: string; resources?: string | null; repo?: string | null };
  readonly seatsPath: () => string;
  readonly locale: () => string;
  readonly allowed: () => boolean;
  readonly run: (args: readonly string[]) => Promise<{ code: number | null; stdout: string }>;
  readonly log: (line: string) => void;
}

export function createChatConnection(deps: ChatConnectionDeps): () => Promise<void> {
  let done = false;
  return async () => {
    if (done || !deps.allowed()) return;
    done = true;
    try {
      const { app, resources, repo } = deps.server();
      const result = await deps.run(['mcp', 'studio', '--app', app, ...(resources ? ['--resources', resources] : ['--repo', repo ?? '']),
        '--seats', deps.seatsPath(), '--locale', deps.locale()]);
      deps.log(`[booth-studio] chat commands (${result.code}): ${result.stdout.trim().split('\n').at(-1)}`);
    } catch (error) {
      deps.log(`[booth-studio] chat commands not connected: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
}
