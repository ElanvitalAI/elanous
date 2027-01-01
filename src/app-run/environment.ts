/** Only the APP_ namespace is available to app-supplied values. */
export function appEnvironment(values: Readonly<Record<string, string>> | undefined): Record<string, string> {
  const safe: Record<string, string> = Object.create(null);
  if (!values) return safe;
  for (const [name, value] of Object.entries(values)) {
    if (/^APP_[A-Z][A-Z0-9_]*$/.test(name) && typeof value === 'string' && !value.includes('\0')) safe[name] = value;
  }
  return safe;
}
