// Short-lived YAML readers spend memory compiling code they only run once.
// Keep the JavaScript interpreter and SharedArrayBuffer support enabled.
const jitTiers = ['BUN_JSC_useBaselineJIT', 'BUN_JSC_useDFGJIT', 'BUN_JSC_useFTLJIT'] as const;
const marker = 'ELANOUS_LOOP_RSS_BOOT';

export function applyLoopRssRuntime(): void {
  const inherited = process.env[marker];
  if (inherited !== undefined) {
    const added = new Set(inherited.split(','));
    for (const tier of jitTiers) if (added.has(tier)) delete process.env[tier];
    delete process.env[marker];
    Bun.unsafe.gcAggressionLevel(2);
    return;
  }
  // An explicit preload or watch mode may already have established runtime state.
  if (typeof process.execve !== 'function' || ('isStandaloneExecutable' in Bun && Bun.isStandaloneExecutable)
    || process.execArgv.some(arg => arg !== '--smol')) return;

  const env = { ...process.env };
  const added = jitTiers.filter(tier => env[tier] === undefined);
  for (const tier of added) env[tier] = 'false';
  env[marker] = added.join(',');
  // Replace this process before loading the CLI, so there is one CLI PID and its
  // peak RSS includes the full command. Keep explicit JSC settings intact.
  try {
    process.execve(process.execPath, [process.execPath, '--smol', ...process.argv.slice(1)], env);
  } catch {
    // execve is unavailable on some supported platforms. Keep the regular CLI.
  }
}
