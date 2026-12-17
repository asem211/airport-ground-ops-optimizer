export function formatSimClock(simSec: number): string {
  // Anchor simulation t=0 to 06:00:00 UTC morning bank
  const total = Math.max(0, Math.round(simSec)) + 6 * 3600;
  const hrs = Math.floor(total / 3600) % 24;
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatSimShort(simSec: number): string {
  const total = Math.max(0, Math.round(simSec)) + 6 * 3600;
  const hrs = Math.floor(total / 3600) % 24;
  const mins = Math.floor((total % 3600) / 60);
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
}
