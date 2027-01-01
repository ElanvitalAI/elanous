/** The authored level-one goal heading, never a fallback derived from surrounding prose. */
export function goalHeading(goal: string | undefined): string | undefined {
  if (!goal) return undefined;
  let fence: { marker: string; length: number } | undefined;
  for (const line of goal.split(/\r?\n/)) {
    const delimiter = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (delimiter) {
      const run = delimiter[1]!;
      if (!fence) fence = { marker: run[0]!, length: run.length };
      else if (run[0] === fence.marker && run.length >= fence.length && !delimiter[2]!.trim()) fence = undefined;
      continue;
    }
    if (fence) continue;
    const match = line.match(/^ {0,3}#[ \t]+(.*?)[ \t]*$/);
    if (!match) continue;
    const heading = match[1]!.trim();
    return heading && heading.toLowerCase() !== 'none' ? heading : undefined;
  }
  return undefined;
}
