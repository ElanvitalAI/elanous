export interface PublishStep { what: string; command: string; args: string[]; cwd: string }

export interface ReleaseInfo { tagName: string; isPrerelease: boolean; isDraft: boolean; isLatest: boolean; publishedAt: string }

export function planYank(releases: readonly ReleaseInfo[], tag: string, repo: string, undo = false): PublishStep[] {
  const target = releases.find((r) => r.tagName === tag);
  if (!target) throw new Error(`없는 릴리스다: ${tag}`);
  const version = tag.replace(/^v/, '');
  if (undo) {
    return [{ what: `${tag} 되돌리기 — 정식 판 ⊕ Latest ⊕ 제목 원래대로`, command: 'gh', args: ['release', 'edit', tag, '--repo', repo, '--prerelease=false', '--latest', '--title', `elanous ${tag}`], cwd: '.' }];
  }
  if (target.isPrerelease) throw new Error(`이미 pre-release 다(yank 됐거나 미리보기): ${tag} — 되돌리려면 --undo`);
  const previous = releases
    .filter((r) => r.tagName !== tag && !r.isPrerelease && !r.isDraft)
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))[0];
  if (!previous) throw new Error(`${tag} 말고 정식 판이 없다 — 내리면 Latest 가 비어 한 줄 설치가 전부 실패한다. 내리지 않는다`);
  return [
    { what: `${tag} 내리기 — pre-release 로 강등 ⊕ Latest 해제 ⊕ 제목 (yanked) · 자산은 남긴다`, command: 'gh', args: ['release', 'edit', tag, '--repo', repo, '--prerelease', '--latest=false', '--title', `elanous ${tag} (yanked)`], cwd: '.' },
    { what: `${previous.tagName} 을 Latest 로 — latest/download/install.sh 가 이 판을 준다(v${version} 을 고정한 사용자는 ELANOUS_VERSION=${version} 로 여전히 받는다)`, command: 'gh', args: ['release', 'edit', previous.tagName, '--repo', repo, '--latest'], cwd: '.' },
  ];
}
