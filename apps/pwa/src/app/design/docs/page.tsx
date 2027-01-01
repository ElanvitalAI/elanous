'use client';

// DESIGN-DOCS-TABS — /design/docs: the documents of a project, seen and edited in tabs. `?path=` opens one, `?project=` names the project.
import { DocTabs } from '@/components/design/docs/DocTabs';
import { useDaemon } from '@/components/providers/DaemonProvider';

export default function DesignDocsPage() {
  const { client } = useDaemon();
  return <DocTabs client={client} />;
}
