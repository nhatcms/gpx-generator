import type { RoutePoint } from '../core/types';

/** Một ngày trong danh sách chạy đôi, như người dùng thấy trên form. */
export interface PairDayRow {
  id: number;
  enabled: boolean;
  startTime: Date;
  /** Quãng đường, km. */
  distanceKm: number;
  /** Tuyến gán riêng cho ngày này; null thì dùng tuyến đang vẽ trên bản đồ. */
  route: RoutePoint[] | null;
}

export const MAX_PAIR_DAYS = 14;

/** Đổi số ngày: ngày mới là ngày kế tiếp của ngày cuối, cùng giờ và quãng đường. */
export function resizeDays(days: readonly PairDayRow[], count: number): PairDayRow[] {
  const target = Math.max(1, Math.min(MAX_PAIR_DAYS, Math.round(count)));
  if (target <= days.length) return days.slice(0, target);
  const out = [...days];
  let nextId = days.reduce((m, d) => Math.max(m, d.id), 0) + 1;
  while (out.length < target) {
    const last = out[out.length - 1]!;
    const start = new Date(last.startTime);
    start.setDate(start.getDate() + 1);
    out.push({ id: nextId, enabled: true, startTime: start, distanceKm: last.distanceKm, route: null });
    nextId += 1;
  }
  return out;
}

/** Ngày được bật, kèm chỉ số gốc (để hạt giống không đổi khi bật/tắt ngày khác). */
export function enabledDays(days: readonly PairDayRow[]): { day: PairDayRow; index: number }[] {
  return days.flatMap((day, index) => (day.enabled ? [{ day, index }] : []));
}
