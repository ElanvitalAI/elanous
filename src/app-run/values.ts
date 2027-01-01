/** Extra app values use a private namespace, never process-control environment names. */
export function appValues(_app: string): Readonly<Record<string, string>> | undefined {
  return undefined;
}
