export interface MergedPrRunResult {
  status: number | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
}

/** One `gh` invocation; resolves when the process exits. */
export type MergedPrRunner = (
  command: string,
  args: readonly string[],
  cwd: string,
  timeoutMs?: number,
) => Promise<MergedPrRunResult>;
