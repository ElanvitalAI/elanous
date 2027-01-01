// Choices are made in the browser's local time zone, not the server's zone.
export function laterChoices(now: number, deadline?: number | null): { label: string; until: number }[] {
  const tonight = new Date(now); tonight.setHours(20, 0, 0, 0);
  const tomorrow = new Date(now); tomorrow.setDate(tomorrow.getDate() + 1); tomorrow.setHours(8, 0, 0, 0);
  return [
    { label: 'In one hour', until: now + 3_600_000 },
    { label: 'Tonight at 8:00', until: tonight.getTime() },
    { label: 'Tomorrow at 8:00', until: tomorrow.getTime() },
  ].filter(choice => choice.until > now && (deadline == null || choice.until < deadline));
}
