// Only Bun failure titles are evidence. Never match a log path, exit code or stack frame.
export interface RatchetRun { rc: number; out: string }

export function ratchetNames(output: string): string[] {
  return [...new Set(Array.from(output.matchAll(/^RATCHET_TEST \(fail\)[ \t]+(.+)$/gm),
    m => m[1]!.trim().replace(/ \[\d+(?:\.\d+)?m?s\]$/, '')).filter(Boolean))];
}

export function baselineRatchet(car: RatchetRun, mainNames: readonly string[]): RatchetRun {
  if (car.rc !== 1 || !mainNames.length) return car;
  const names = ratchetNames(car.out);
  if (!names.length || /RATCHET_INCOMPLETE/.test(car.out)) return car;
  const fresh = names.filter(name => !mainNames.includes(name));
  if (!fresh.length) return { rc: 0, out: car.out + '\nratchet preexisting-only ' + JSON.stringify(names) };
  // Keep the new names first even when the ordinary diagnostic excerpt is truncated.
  return { rc: 1, out: [...fresh.map(name => 'RATCHET_TEST (fail) ' + name),
    ...car.out.split('\n').filter(line => !line.startsWith('RATCHET_TEST (fail) '))].join('\n') };
}
