// A holds file is human-editable: accept a single PR number with an optional # and surrounding whitespace.
const warned = new Set<string>();

export function holdKeyNumber(key: string): number | null {
  const match = /^#?(\d+)$/.exec(key.trim());
  if (!match) return null;
  const number = Number(match[1]);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

/** Warn once per file and bad key in this process, regardless of how many readers visit it. */
export function warnInvalidHoldKey(file: string, key: string): void {
  const id = JSON.stringify([file, key]);
  if (warned.has(id)) return;
  warned.add(id);
  console.warn(`land holds: ignoring invalid PR key ${JSON.stringify(key)} in ${file}`);
}
