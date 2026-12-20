// Only public feature bullets become captions. Drop Markdown destinations and PR references.
export function showcaseFeatures(notes: string): string[] {
  const features = new Set<string>();
  let visible = false;
  for (const line of notes.split(/\r?\n/)) {
    if (/^#{1,6}\s/.test(line)) visible = /^##\s+(What you get|Behavior changes|Feat|Features)$/i.test(line.trim());
    if (!visible || !/^[-*+]\s/.test(line)) continue;
    const text = line.slice(2).replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/\(#\d+\)/g, '').replace(/[`*]/g, '').replace(/\s+/g, ' ').trim().replace(/\.$/, '');
    if (!text || /https?:\/\/|[<>]|^(internal|chore|ci|test|build|refactor)\b/i.test(text)) continue;
    const chars = Array.from(text);
    features.add(chars.length > 80 ? chars.slice(0, 79).join('') + '…' : text);
  }
  return [...features];
}
