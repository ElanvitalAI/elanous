import type { Command } from 'commander';
import type { FeatureViewer } from '../members/feature-access.js';

const tierWords: Record<string, string> = { everyone: '모두 / Everyone', member: '회원 / Member', paid: '유료 회원 / Paid', company: '회사 / Company' };
const stateWords: Record<string, string> = { open: '공개 / Open', preview: '미리 보기 / Preview', hidden: '공개 전 / Not yet public' };

/** Read-only view of the presentation policy; it is not an authorization check. */
export function registerFeatureCli(program: Command, options: { viewer?: () => Promise<FeatureViewer> } = {}): void {
  const getViewer = async () => options.viewer ? options.viewer() : (await import('../members/feature-viewer-server.js')).localFeatureViewerSource().refresh();
  const feature = program.command('feature').description('기능 공개 상태 보기 / Inspect feature availability');
  feature.command('list').description('기능 목록 / List features').option('--json', 'JSON').option('--all', '회사 계정의 전체 고객 기능 / All customer features for company accounts')
    .action(async (options: { json?: boolean; all?: boolean }) => {
      const { featureTable, mayUseFeature } = await import('../members/feature-access.js');
      const viewer = await getViewer();
      if (options.all && !viewer.company) {
        console.error('회사 계정에서만 전체 목록을 볼 수 있습니다. / The full list is available to company accounts.');
        process.exitCode = 1; // 출처: CLI convention for an unavailable feature.
        return;
      }
      // Company membership alone does not establish that a person is at headquarters.
      const customerRows = featureTable.filter((row) => row.audience !== 'hq');
      const rows = options.all ? customerRows : customerRows.filter((row) => mayUseFeature(row.id, viewer).allowed);
      if (options.json) console.log(JSON.stringify(rows));
      else for (const row of rows) console.log(`${row.name.ko} / ${row.name.en} · ${options.all ? `${tierWords[row.tier]} · ` : ''}${stateWords[row.state]}`);
    });
  feature.command('show <id>').description('기능 상세 / Show a feature').action(async (id: string) => {
    const { featureTable, mayUseFeature } = await import('../members/feature-access.js');
    const viewer = await getViewer();
    const row = featureTable.find((item) => item.id === id);
    if (!row || !mayUseFeature(id, viewer).allowed) {
      console.error('기능을 찾을 수 없거나 공개 전입니다. / Feature unavailable.');
      process.exitCode = 1; // 출처: CLI convention for an unavailable feature.
      return;
    }
    console.log(`${row.name.ko} / ${row.name.en}\n${tierWords[row.tier]} · ${stateWords[row.state]}\n${row.reason}`);
  });
}
