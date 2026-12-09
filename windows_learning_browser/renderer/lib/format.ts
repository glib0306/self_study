export function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const v = bytes / Math.pow(1024, i);
  return (i === 0 ? v.toFixed(0) : v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2)) + ' ' + units[i];
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '-';
  const p = (n: number) => (n < 10 ? '0' : '') + n;
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

export function formatDate(iso: string | null | undefined): string {
  return formatDateTime(iso).slice(0, 10);
}

export function relativeTime(iso: string, labels: { today: string; yesterday: string } = { today: 'Today', yesterday: 'Yesterday' }): string {
  const d = new Date(iso);
  const now = new Date();
  const p = (n: number) => (n < 10 ? '0' : '') + n;
  const time = p(d.getHours()) + ':' + p(d.getMinutes());
  const startOfDay = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOfDay(now) - startOfDay(d)) / 86400000);
  if (days === 0) return labels.today + ' ' + time;
  if (days === 1) return labels.yesterday + ' ' + time;
  return formatDateTime(iso);
}

export function percent(part: number, total: number): string {
  return total > 0 ? Math.round((100 * part) / total) + '%' : '0%';
}

export function initials(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w.charAt(0).toUpperCase())
      .join('') || '?'
  );
}

export function errorMessage(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return m.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const p = (n: number) => (n < 10 ? '0' : '') + n;
  return (h > 0 ? h + ':' + p(m) : p(m)) + ':' + p(sec);
}

export function round1(v: number | null | undefined): string {
  if (v == null || !isFinite(v)) return '-';
  return (Math.round(v * 10) / 10).toString();
}
