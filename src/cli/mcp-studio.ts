// PAVILION-CHAT-ALLOW-LIST — `elanous mcp studio`: the desktop app tells its own service about the Pavilion commands, so the chat
// can use them without the person connecting anything. Which commands: graphs/policies/studio-mcp.yaml `chat` (free, inside this PC).
import { isAbsolute } from 'node:path';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { connectElanousStudio, type StudioLocale } from '../kit/studio-mcp/connect.js';
import type { StudioMcpLocateInput } from '../kit/studio-mcp/locate.js';

export interface McpStudioOpts {
  app: string;
  resources?: string;
  repo?: string;
  seats?: string;
  locale?: string;
  configDir?: string;
  reload: () => Promise<{ exitCode: number }>;
  log?: (line: string) => void;
  /** Between two tries of `reload`. */
  wait?: () => Promise<void>;
}

export async function runMcpStudio(opts: McpStudioOpts): Promise<{ exitCode: number }> {
  const log = opts.log ?? ((line: string) => { process.stdout.write(`${line}\n`); });
  const locate: StudioMcpLocateInput = opts.repo
    ? { execPath: opts.app, repoRoot: opts.repo, bunPath: opts.app }
    : { execPath: opts.app, resourcesPath: opts.resources ?? null };
  if (![opts.app, opts.repo ?? opts.resources].every(path => path && isAbsolute(path))) {
    log('✗ --app and --resources need whole paths');
    return { exitCode: 1 };
  }
  const locale: StudioLocale = opts.locale === 'ko' ? 'ko' : 'en';
  const result = await connectElanousStudio({
    configDir: opts.configDir ?? getElanousConfigDir(), locate, ...(opts.seats ? { seatsPath: opts.seats } : {}), locale, automatic: true,
  });
  if (!result.ok) {
    log(`✗ ${result.code}: ${result.message}`);
    return { exitCode: 1 };
  }
  log(result.changed ? 'connected' : 'as before');
  if (!result.changed) return { exitCode: 0 };
  // The app asks right after the service answered, so a refusal is the service still starting.
  for (let left = 3; left > 0; left -= 1) {
    if ((await opts.reload()).exitCode === 0) return { exitCode: 0 };
    // reason: a service that is still starting answers a few seconds later
    if (left > 1) await (opts.wait ?? (() => new Promise<void>(done => { setTimeout(done, 3_000); })))();
  }
  log('✗ connected, but the service did not read it yet. It does at its next start.');
  return { exitCode: 1 };
}
