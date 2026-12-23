/** True when `answered` is `asked` or its dated snapshot (`-YYYYMMDD` or `-YYYY-MM-DD`). */
export function isSameResponseModel(asked: string, answered: string): boolean {
  if (answered === asked) return true;
  return answered.startsWith(`${asked}-`) && /^(?:\d{8}|\d{4}-\d{2}-\d{2})$/.test(answered.slice(asked.length + 1));
}
