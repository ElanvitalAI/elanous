export function requestScreenCommand(action: string, windowHost: Pick<Window, 'open'> = window) {
  windowHost.open('elanous://screen-command/' + action, '_blank');
}
