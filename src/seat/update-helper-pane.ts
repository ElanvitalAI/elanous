export const updateHelperWorkspace = 'HND-OPS';
const updateTitlePrefix = 'update-seat ';

export const updateHelperTitle = (seat: string): string => `${updateTitlePrefix}${seat}`;

export function isUpdateHelperPane(workspace: string, title: string): boolean {
  return workspace === updateHelperWorkspace && title.startsWith(updateTitlePrefix);
}
