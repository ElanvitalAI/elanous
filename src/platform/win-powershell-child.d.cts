type Env = Readonly<Record<string, string | undefined>>;
export function windowsPowerShellEnv(file: string, parent?: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
export function windowsPowerShellEnv(file: string, parent: Record<string, string>): Record<string, string>;
export function windowsPowerShellEnv(file: string, parent: Env): Env;
export function spawnWindowsPowerShell<T>(
  run: (file: string, args: string[], env: NodeJS.ProcessEnv) => T,
  args: string[] | string, parent?: Env, file?: string, options?: PowerShellOptions,
): T;
interface PowerShellOptions {
  runtime?: string;
  discovered?: string;
  probe?: (file: string, args: string[], opts: import('node:child_process').SpawnSyncOptionsWithStringEncoding) => { status: number | null; stdout?: string } | null;
}
export function resolvePowerShell(parent?: Env, options?: PowerShellOptions): { file: string; version: string | null };
export function legacyPowerShell(parent?: Env): string;
