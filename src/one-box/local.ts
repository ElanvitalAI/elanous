const KEY_EXTENSIONS = ['.pem', '.key', '.p12', '.pfx', '.jks', '.keystore', '.kdbx', '.secret', '.ppk'] as const;
const KEY_NAMES = new Set(['id_rsa', 'id_ed25519', 'id_ecdsa', 'id_dsa', 'authorized_keys', 'known_hosts', 'credentials.json', 'service-account.json', 'secrets.json', 'secrets.yaml', 'secrets.yml']);
const KEY_PREFIXES = ['id_rsa.', 'id_ed25519.', 'id_ecdsa.', 'id_dsa.', '.env'] as const;

/** Hidden folders (dot-segments) and key/credential files are never offered or opened. */
export function isHiddenOrKeyPath(targetPath: string, baseDir?: string): boolean {
  if (!targetPath || targetPath.includes('\0')) return true;
  let effective = targetPath;
  if (baseDir) {
    const normBase = baseDir.replace(/[\\/]+$/, '');
    if (normBase && (effective === normBase || effective.startsWith(`${normBase}/`) || effective.startsWith(`${normBase}\\`))) {
      effective = effective.slice(normBase.length + 1);
    }
  }
  const segments = effective.split(/[\\/]+/).filter(Boolean);
  if (!segments.length) return true;
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]!;
    if (i === 0 && /^[A-Za-z]:$/.test(seg)) continue;
    if (seg.startsWith('.')) return true;
    const lower = seg.toLowerCase();
    if (lower.includes('private_key') || lower.includes('secret_key')) return true;
  }
  const file = segments[segments.length - 1]!.toLowerCase();
  if (KEY_NAMES.has(file)) return true;
  if (KEY_EXTENSIONS.some(ext => file.endsWith(ext))) return true;
  if (KEY_PREFIXES.some(prefix => file.startsWith(prefix))) return true;
  return false;
}
