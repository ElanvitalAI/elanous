// PACKAGE-NO-SYMLINK · WIN-BUILD-LINK-PREFLIGHT: links that may not reach a shipped package or the Windows build. npm drops them without a
// word, and the Windows signing host unpacks them as an administrator while the build runs as a normal account: copying a link then fails
// with EPERM minutes after the paid VM was leased (12-22 rehearsal).
const LINK_MODE = '120000';
/** Trees npm never packs and the desktop build never copies. */
const UNPACKED = ['apps/ios/', 'test/', 'docs/', '.rules/', '.claude/', '.github/'];

/** The links in `git ls-files -s` or `git ls-tree -r` output, outside the trees that never ship. */
export const packedLinks = (listing: string): string[] => listing.split('\n')
  .filter(l => l.startsWith(`${LINK_MODE} `)).map(l => l.slice(l.indexOf('\t') + 1)).filter(f => !UNPACKED.some(d => f.startsWith(d)));
