/** Compact civil duration for confirmed operational timestamps; never invent a missing age. */
export function formatShiftDuration(minutes: number | null | undefined): string | undefined {
  if (minutes == null || !Number.isFinite(minutes) || minutes < 0) return undefined;
  const total = Math.floor(minutes);
  if (total >= 48 * 60) {
    const days = Math.floor(total / 1440);
    const hours = Math.floor((total % 1440) / 60);
    return `${days} dias${hours ? ` ${hours}h` : ''}`;
  }
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  return hours ? `${hours}h${rest ? ` ${rest}min` : ''}` : `${rest} min`;
}
