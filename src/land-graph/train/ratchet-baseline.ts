// Only Bun failure titles are evidence. Never match a log path, exit code or stack frame.
export interface RatchetRun { rc: number; out: string }

export function ratchetNames(output: string): string[] {
  return [...new Set(Array.from(output.matchAll(/^RATCHET_TEST \(fail\)[ \t]+(.+)$/gm),
    m => m[1]!.trim().replace(/ \[\d+(?:\.\d+)?m?s\]$/, '')).filter(Boolean))];
}

/** A named assertion is not evidence that the remaining test modules loaded. */
export function ratchetMeasurementIssue(output: string): string | undefined {
  const module = output.split('\n').find(line => /(?:Cannot find (?:module|package)|ModuleNotFound|ResolveMessage:|SyntaxError:|error: (?:Could not resolve|No matching export|Cannot find))/.test(line));
  if (module) return 'module-load: ' + module.trim();
  if (/RATCHET_INCOMPLETE/.test(output)) return 'incomplete test run';
  return undefined;
}

export function baselineRatchet(car: RatchetRun, mainNames: readonly string[]): RatchetRun {
  if (car.rc !== 1 || !mainNames.length) return car;
  const names = ratchetNames(car.out);
  if (!names.length || ratchetMeasurementIssue(car.out)) return car;
  const fresh = names.filter(name => !mainNames.includes(name));
  if (!fresh.length) return { rc: 0, out: car.out + '\nratchet preexisting-only ' + JSON.stringify(names) };
  // Keep the new names first even when the ordinary diagnostic excerpt is truncated.
  return { rc: 1, out: [...fresh.map(name => 'RATCHET_TEST (fail) ' + name),
    ...car.out.split('\n').filter(line => !line.startsWith('RATCHET_TEST (fail) '))].join('\n') };
}
