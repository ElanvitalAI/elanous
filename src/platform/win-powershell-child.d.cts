type Env = Readonly<Record<string, string | undefined>>;
export function windowsPowerShellEnv(file: string, parent?: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
export function windowsPowerShellEnv(file: string, parent: Record<string, string>): Record<string, string>;
export function windowsPowerShellEnv(file: string, parent: Env): Env;
export function spawnWindowsPowerShell<T>(
  run: (file: string, args: string[], env: NodeJS.ProcessEnv) => T,
  args: string[] | string, parent?: Env, file?: string, options?: PowerShellOptions,
): T;
interface PowerShellOptions {
  discovered?: string;
  /** Reads the Elanous pwsh marker (WIN-PWSH7-CHILD-FIRST) — default node:fs; a test universe passes a fake one. */
  fs?: { readFileSync(file: string, encoding: 'utf8'): string; existsSync(file: string): boolean; statSync?(file: string): unknown };
  /** Can the doctor write its rejection flag in this folder? Default: one write per process on Windows. */
  canRecord?: (userRoot: string) => boolean;
  probe?: (file: string, args: string[], opts: import('node:child_process').SpawnSyncOptionsWithStringEncoding) => { status: number | null; stdout?: string } | null;
}
export function resolvePowerShell(parent?: Env, options?: PowerShellOptions): { file: string; version: string | null };
/** Keep the doctor's answer for this desktop bundle in this process, whether or not its flag could be written. */
export function refuseBundledPowerShell(dir: string, refused?: boolean): void;
export function legacyPowerShell(parent?: Env): string;
