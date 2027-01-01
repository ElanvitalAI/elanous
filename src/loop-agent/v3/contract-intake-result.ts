// Interpret the contract-intake process result at the BRD eln boundary.
// Exit zero does not imply that the requested cell was applied.
export function contractIntakeResult(argv: readonly string[], status: number | null, stdout: string, stderr: string): { ok: boolean; out: string } {
  const output = `${stdout}${stderr}`;
  if (argv[2] !== 'contract-intake') return { ok: status === 0, out: output };
  const cell = argv[argv.indexOf('--cell') + 1] ?? '';
  const version = argv[argv.indexOf('--version') + 1] ?? '';
  try {
    const result = JSON.parse(stdout) as { applied?: string[]; failed?: Record<string, string>; needsContract?: Array<{ id: string; reason?: string }> };
    if (status === 0 && result.applied?.includes(cell)) return { ok: true, out: output };
    const row = result.needsContract?.find(item => item.id === cell);
    const reason = row?.reason?.trim() || result.failed?.[cell]?.trim() || (row || status !== 0 ? 'contract-intake gave no reason' : 'not waiting for a contract any more');
    return { ok: false, out: `${cell}@${version}: contract-intake: ${reason}` };
  } catch {
    return { ok: false, out: `${cell}@${version}: contract-intake: ${output.trim() || 'contract-intake gave no reason'}` };
  }
}
