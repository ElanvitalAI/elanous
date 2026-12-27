// Heuristics are deliberately conservative, not a guarantee that content is public.
export const BOT_TEMPLATE_PATTERNS = [
  { marker: 'secret', pattern: /(?:\b(?:api[_ -]?key|secret|token|password|passwd|credential)\b\s*[:=]\s*\S+|\b(?:sk|ghp|github_pat|xox[baprs])-[_a-zA-Z0-9-]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/i },
  { marker: 'inside-address', pattern: /(?:\b(?:localhost|[\w-]+\.local|[\w-]+\.internal)\b|\b(?:10\.(?:\d{1,3}\.){2}\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|127\.(?:\d{1,3}\.){2}\d{1,3})\b|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b)/i },
  { marker: 'phone', pattern: /(?:\+?\d[\d ().-]{7,}\d)/ },
  { marker: 'person', pattern: /(?:\b(?:Mr|Mrs|Ms|Dr)\.?\s+[A-Z][a-z]+\b|\b[A-Z][a-z]+\s+[A-Z][a-z]+\b)/ },
  { marker: 'folder-path', pattern: /(?:\/(?:home|Users|private|var|tmp|etc|opt|mnt)\/[^\s]+|\b[A-Za-z]:\\[^\s]+|(?:^|\s)(?:\.\.\/|\.\/)[^\s]+)/ },
] as const;
