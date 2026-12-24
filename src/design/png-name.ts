/** One rule for a project's PNG names (Booth list, Booth import, Design list, Design view): any language and spaces, never a path. */
export function isProjectPngName(name: string): boolean {
  return /\.png$/iu.test(name) && name.length > 4 && name.length <= 255 && !name.startsWith('.') && !name.includes('..') && !/[\p{Cc}/\\:]/u.test(name);
}
