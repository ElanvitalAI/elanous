// SimKit fixture: the shipped hook and layout, with only the daemon supplied by the device.
import { TerminalPaneLayout } from './TerminalPanel';
import { usePaneSplits } from './SplitPanes';

export function SplitPanesSim() {
  const { control, menu } = usePaneSplits({ destroyShell: () => {}, workdirOf: () => undefined });
  return <><TerminalPaneLayout layout={{ layouts: [], unknown: [] }} sessionId="sim-session" terminalIds={['main']} activeId="main" onForeignInputActivity={() => {}} split={control} />{menu}</>;
}
