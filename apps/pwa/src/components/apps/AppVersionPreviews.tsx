import type { InstantAppVersion } from '../../../../../src/instant-apps/store';
import { VersionPicture } from '../my-apps/VersionPicture';

/** Links select a snapshot; opening one never changes the live version. */
export function AppVersionPreviews({ slug, versions }: { slug: string; versions: readonly Pick<InstantAppVersion, 'n' | 'preview' | 'base'>[] }) {
  const previews = versions.filter(version => version.preview);
  if (!previews.length) return null;
  return <details className="border-b border-border p-2 text-sm">
    <summary>Change previews</summary>
    <ul>{previews.map(version => <li key={version.n}>
      <VersionPicture id={`page:${slug}`} version={String(version.n)} />
      <a className="underline" href={`/app/apps/run/?app=${encodeURIComponent(slug)}&version=${version.n}`}>Preview v{version.n}</a>
      {version.base !== undefined && <> (based on v{version.base})</>}
    </li>)}</ul>
  </details>;
}
