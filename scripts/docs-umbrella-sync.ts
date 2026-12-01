#!/usr/bin/env bun
/** Read-only docs change report. This command does not install merge or daily triggers. */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

export interface Issue { path: string; reason: string }
export function checkChangedDocs(paths: string[], conductor: string, read: (path: string) => string | null): Issue[] {
  const issues: Issue[] = [];
  for (const path of [...new Set(paths)].sort()) {
    if (!path.startsWith('docs/conductor/') || !path.endsWith('.md') || path === 'docs/conductor/CONDUCTOR.md' || path.startsWith('docs/conductor/cells/')) continue;
    const body = read(path);
    if (body === null) continue;
    const withoutFrontmatter = body.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '');
    if (!withoutFrontmatter.split(/\r?\n/).slice(0, 6).some(line => line.includes('🔗') && line.includes('우산') && line.includes('CONDUCTOR'))) {
      issues.push({ path, reason: 'missing umbrella header in first six body lines' });
    }
    const relative = path.slice('docs/conductor/'.length);
    if (!conductor.includes(`](${relative})`) && !conductor.includes(`](${relative}#`)) {
      issues.push({ path, reason: 'no direct CONDUCTOR link; assess section placement manually' });
    }
  }
  return issues;
}

export interface UmbrellaPlacement {
  path: string
  title: string
  headerSection: number | null
  linkedSections: number[]
  status: 'confirmed' | 'needs-reconfirmation'
  detail: string
}

export interface ConductorSection { num: number; start: number; end: number }

const UMBRELLA_SECTION_RE = /CONDUCTOR\s*§\s*(\d+)/;

/** Explicit `CONDUCTOR §x` declaration in the umbrella header line (first six body lines). Null = no explicit declaration. */
export function umbrellaHeaderSection(body: string): number | null {
  const withoutFrontmatter = body.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '');
  for (const line of withoutFrontmatter.split(/\r?\n/).slice(0, 6)) {
    if (line.includes('🔗') && line.includes('우산') && line.includes('CONDUCTOR')) {
      const found = UMBRELLA_SECTION_RE.exec(line);
      if (found) return Number(found[1]);
    }
  }
  return null;
}

/** Level-2 numbered sections (`## 0.` … `## 9.`) of CONDUCTOR. */
export function conductorSections(conductor: string): ConductorSection[] {
  const heading = /^## (\d+)\..*$/gm;
  const starts: { num: number; start: number; lineEnd: number }[] = [];
  let found: RegExpExecArray | null;
  while ((found = heading.exec(conductor))) starts.push({ num: Number(found[1]), start: found.index, lineEnd: found.index + found[0].length });
  return starts.map((h, i) => ({ num: h.num, start: h.lineEnd, end: i + 1 < starts.length ? starts[i + 1].start : conductor.length }));
}

function linksDoc(text: string, relative: string): boolean {
  return text.includes(`](${relative})`) || text.includes(`](${relative}#`);
}

function docTitle(body: string): string {
  const found = /^#\s+(.+)$/m.exec(body);
  if (found) return found[1].trim();
  const first = body.split(/\r?\n/).find(line => line.trim());
  return first ? first.trim().replace(/^#+\s*/, '') || 'Untitled' : 'Untitled';
}

/**
 * Placement per OP decision: connect a changed doc only to the section BOTH sides point at —
 * the doc header's explicit `CONDUCTOR §x` and a matching numbered section, with no conflicting link elsewhere.
 * Anything else (missing header, conflict, missing section) is reported as needs-reconfirmation without guessing.
 */
export function planUmbrellaPlacements(paths: string[], conductor: string, read: (path: string) => string | null): UmbrellaPlacement[] {
  const sections = conductorSections(conductor);
  const placements: UmbrellaPlacement[] = [];
  for (const path of [...new Set(paths)].sort()) {
    if (!path.startsWith('docs/conductor/') || !path.endsWith('.md') || path === 'docs/conductor/CONDUCTOR.md' || path.startsWith('docs/conductor/cells/')) continue;
    const body = read(path);
    if (body === null) continue;
    const relative = path.slice('docs/conductor/'.length);
    const title = docTitle(body);
    const headerSection = umbrellaHeaderSection(body);
    const linkedSections = sections.filter(s => linksDoc(conductor.slice(s.start, s.end), relative)).map(s => s.num);
    if (headerSection === null) {
      placements.push({ path, title, headerSection: null, linkedSections, status: 'needs-reconfirmation', detail: linkedSections.length ? `missing umbrella header; CONDUCTOR §${linkedSections.join(', §')} links this doc` : 'missing umbrella header in first six body lines' });
    } else if (linkedSections.some(n => n !== headerSection)) {
      placements.push({ path, title, headerSection, linkedSections, status: 'needs-reconfirmation', detail: `conflict: CONDUCTOR §${linkedSections.join(', §')} links this doc but header says §${headerSection}; no auto edit` });
    } else if (!sections.some(s => s.num === headerSection)) {
      placements.push({ path, title, headerSection, linkedSections, status: 'needs-reconfirmation', detail: `header names CONDUCTOR §${headerSection} but no such section; no auto edit` });
    } else {
      placements.push({ path, title, headerSection, linkedSections, status: 'confirmed', detail: linkedSections.includes(headerSection) ? `confirmed in CONDUCTOR §${headerSection}` : `header names CONDUCTOR §${headerSection}; link missing there` });
    }
  }
  return placements;
}

/** Idempotent, confirmed-scope-only link update: append the doc link into the confirmed section (no sentence overwritten, no duplicates). */
export function ensureSectionLinks(conductor: string, placements: UmbrellaPlacement[]): { next: string; changed: boolean; added: string[] } {
  let next = conductor;
  const added: string[] = [];
  for (const placement of placements) {
    if (placement.status !== 'confirmed' || placement.headerSection === null) continue;
    const relative = placement.path.slice('docs/conductor/'.length);
    const sections = conductorSections(next); // recompute: earlier inserts shift offsets
    const section = sections.find(s => s.num === placement.headerSection);
    if (!section || linksDoc(next.slice(section.start, section.end), relative)) continue; // already linked → no-op without duplication
    next = `${next.slice(0, section.start)}${next.slice(section.start, section.end).replace(/\s+$/, '')}\n\n- [${placement.title}](${relative})\n\n${next.slice(section.end)}`;
    added.push(`${placement.path} → CONDUCTOR §${placement.headerSection}`);
  }
  return { next, changed: added.length > 0, added };
}

export function renderPlacementDigest(placements: UmbrellaPlacement[]): string {
  return ['Umbrella placements:', ...(placements.length ? placements.map(p => `- ${p.path}: ${p.status} — ${p.detail}`) : ['- (none)'])].join('\n');
}

export function renderDigest(paths: string[], issues: Issue[], range: string): string {
  const docs = [...new Set(paths.filter(p => p.startsWith('docs/')))].sort();
  return [`Docs changes: ${range}`, ...(docs.length ? docs.map(p => `- ${p}`) : ['- (none)']), 'Umbrella review:', ...(issues.length ? issues.map(i => `- ${i.path}: ${i.reason}`) : ['- no issues detected'])].join('\n');
}

if (import.meta.main) {
  try {
    const raw = process.argv.slice(2);
    const apply = raw.includes('--apply');
    const rest = raw.filter(arg => arg !== '--apply');
    const [base, head = 'HEAD'] = rest;
    if (!base || (base.startsWith('-') && base !== '--daily') || head.startsWith('-')) throw new Error('usage: bun scripts/docs-umbrella-sync.ts <base-commit>|--daily [head-commit] [--apply]');
    const root = resolve(import.meta.dir, '..');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const to = git('rev-parse', '--verify', `${head}^{commit}`).trim();
    const from = base === '--daily' ? 'last 24 hours' : git('rev-parse', '--verify', `${base}^{commit}`).trim();
    const commits = base === '--daily' ? git('rev-list', '--first-parent', '--since=24 hours ago', to).trim().split('\n').filter(Boolean) : [];
    const paths = base === '--daily'
      ? commits.flatMap(commit => git('diff-tree', '--root', '-m', '--no-commit-id', '--name-only', '-r', '-z', commit, '--', 'docs/').split('\0').filter(Boolean))
      : git('diff', '--name-only', '-z', from, to, '--', 'docs/').split('\0').filter(Boolean);
    const read = (path: string): string | null => {
      try { return git('show', `${to}:${path}`); } catch { return null; }
    };
    // --apply writes the working tree, so judge and edit against the on-disk CONDUCTOR, never the committed blob.
    const conductor = apply
      ? readFileSync(resolve(root, 'docs/conductor/CONDUCTOR.md'), 'utf8')
      : read('docs/conductor/CONDUCTOR.md');
    if (conductor === null || !conductor.trim()) throw new Error('CONDUCTOR.md unavailable');
    const issues = checkChangedDocs(paths, conductor, read);
    const placements = planUmbrellaPlacements(paths, conductor, read);
    console.log(renderDigest(paths, issues, `${from}..${to}`));
    console.log(renderPlacementDigest(placements));
    if (apply) {
      const ensured = ensureSectionLinks(conductor, placements);
      if (ensured.changed) {
        writeFileSync(resolve(root, 'docs/conductor/CONDUCTOR.md'), ensured.next);
        console.log(['Umbrella link updates (confirmed scope only):', ...ensured.added.map(line => `- ${line}`)].join('\n'));
      } else {
        console.log('Umbrella link updates: no confirmed-scope insert needed (no-op)');
      }
    }
    if (issues.length || placements.some(p => p.status === 'needs-reconfirmation')) process.exitCode = 1;
  } catch (e) { console.error(e instanceof Error ? e.message : String(e)); process.exitCode = 2; }
}
