export function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const v = bytes / Math.pow(1024, i);
  return (i === 0 ? v.toFixed(0) : v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2)) + ' ' + units[i];
}

let dateFormat = 'YYYY-MM-DD';
let timeFormat = '24h';

/** Applies Settings > General date and time formats. */
export function setDateTimeFormat(date: string, time: string): void {
  dateFormat = date;
  timeFormat = time;
}

const p2 = (n: number) => (n < 10 ? '0' : '') + n;

function datePart(d: Date): string {
  const y = String(d.getFullYear());
  const m = p2(d.getMonth() + 1);
  const day = p2(d.getDate());
  return dateFormat === 'DD/MM/YYYY' ? day + '/' + m + '/' + y : dateFormat === 'MM/DD/YYYY' ? m + '/' + day + '/' + y : y + '-' + m + '-' + day;
}

function timePart(d: Date): string {
  if (timeFormat === '12h') {
    const h = d.getHours() % 12 || 12;
    return h + ':' + p2(d.getMinutes()) + (d.getHours() < 12 ? ' AM' : ' PM');
  }
  return p2(d.getHours()) + ':' + p2(d.getMinutes());
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '-';
  return datePart(d) + ' ' + timePart(d);
}

/** "YYYY-MM-DD" (local date) of a timestamp, for <input type="date">. */
export function localDateInput(iso: string | Date): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  return isNaN(d.getTime()) ? '' : d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate());
}

/** Today plus a number of days, as a local "YYYY-MM-DD" date. */
export function localDateInDays(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return localDateInput(d);
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '-';
  const d = new Date(iso);
  return isNaN(d.getTime()) ? '-' : datePart(d);
}

export function relativeTime(iso: string, labels: { today: string; yesterday: string } = { today: 'Today', yesterday: 'Yesterday' }): string {
  const d = new Date(iso);
  const now = new Date();
  const time = timePart(d);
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
