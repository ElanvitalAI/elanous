/** Normalize only timeout's own options. The command after the duration may have its own -k. */
export function launchdTimeoutArguments(args: readonly string[]): readonly string[] {
  const executable = args[0]?.split('/').pop();
  if (executable !== 'timeout' && executable !== 'gtimeout') return args;

  const options: string[] = [];
  let i = 1;
  while (args[i]?.startsWith('-')) {
    const option = args[i++]!;
    if (option === '-k' || option === '--kill-after') {
      i++;
      continue;
    }
    if (option.startsWith('-k') || option.startsWith('--kill-after=')) continue;
    options.push(option);
    if (option === '--') break;
    if (option === '-s' || option === '--signal') options.push(args[i++]!);
  }
  if (!args[i + 1] || !/^(?:\d+\.?\d*|\.\d+)[smhd]?$/u.test(args[i] ?? '')) return args;
  return [args[0]!, '-k', '5', ...options, ...args.slice(i)];
}

/** Build a timeout prefix for a trusted, literal shell duration. */
export function timeoutShellPrefix(duration: string): string {
  if (!/^(?:\d+\.?\d*|\.\d+)[smhd]?$/u.test(duration)) throw new Error('Invalid timeout duration');
  return `timeout -k 5 ${duration}`;
}
