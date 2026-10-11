import type { RoutePoint } from '../types';
import { bearing } from '../geo';
import type { Rng } from './random';

export interface Stop {
  /** Quãng đường tích luỹ nơi xảy ra dừng, mét. */
  distance: number;
  /** Thời lượng dừng, giây. */
  duration: number;
  reason: 'intersection' | 'discretionary';
}

export interface StopParams {
  /** Xác suất dừng tại mỗi giao lộ phát hiện được. */
  intersectionProbability: number;
  /** Khoảng thời gian trung bình giữa hai lần dừng tự chọn, giây. */
  discretionaryInterval: number;
  /** Góc đổi hướng tối thiểu để coi là giao lộ, radian. */
  turnThreshold: number;
}

export const DEFAULT_STOP_PARAMS: StopParams = {
  intersectionProbability: 0.3,
  discretionaryInterval: 25 * 60,
  turnThreshold: (60 * Math.PI) / 180,
};

/**
 * Thời lượng dừng theo phân phối lệch phải — hầu hết ngắn, vài lần dài.
 */
function skewedDuration(rng: Rng, min: number, typical: number, max: number): number {
  const u = rng.next();
  // Luỹ thừa bậc hai đẩy khối lượng về phía giá trị nhỏ.
  const value = min + (typical - min) * (u * u * 3);
  return Math.min(max, Math.max(min, Math.round(value)));
}

/**
 * Tìm các giao lộ: điểm có đổi hướng vượt ngưỡng trong một đoạn ngắn.
 */
function findIntersections(route: readonly RoutePoint[], threshold: number): number[] {
  const out: number[] = [];
  // Bỏ qua hai đầu tuyến: dừng ngay lúc xuất phát hoặc về đích không có ý nghĩa.
  for (let i = 2; i < route.length - 2; i += 1) {
    const before = bearing(route[i - 2]!, route[i]!);
    const after = bearing(route[i]!, route[i + 2]!);
    let delta = Math.abs(after - before);
    if (delta > Math.PI) delta = 2 * Math.PI - delta;
    if (delta >= threshold) out.push(i);
  }
  return out;
}

/**
 * Chèn các khoảng dừng tại vị trí hợp lý dọc tuyến.
 *
 * Strava tính moving time bằng cách loại các đoạn tốc độ dưới ngưỡng, còn
 * elapsed time tính cả. Vì vậy mô hình phải tách bạch hai đại lượng, và giao
 * diện phải hỏi rõ người dùng nhập con số nào.
 */
export function planStops(
  route: readonly RoutePoint[],
  params: StopParams,
  rng: Rng,
  estimatedMovingTime: number,
): Stop[] {
  if (route.length < 5) return [];

  const stops: Stop[] = [];
  const lastPoint = route[route.length - 1]!;
  const totalDistance = lastPoint.distance;

  // Giao lộ: đèn đỏ, nhường đường.
  for (const index of findIntersections(route, params.turnThreshold)) {
    if (rng.next() >= params.intersectionProbability) continue;
    stops.push({
      distance: route[index]!.distance,
      duration: skewedDuration(rng, 20, 45, 90),
      reason: 'intersection',
    });
  }

  // Dừng tự chọn: uống nước, buộc dây giày, chụp ảnh.
  if (params.discretionaryInterval > 0 && estimatedMovingTime > 0) {
    const count = Math.floor(estimatedMovingTime / params.discretionaryInterval);
    for (let k = 1; k <= count; k += 1) {
      const fraction = (k / (count + 1)) * (0.8 + 0.4 * rng.next());
      stops.push({
        distance: Math.min(totalDistance * 0.98, totalDistance * fraction),
        duration: skewedDuration(rng, 10, 22, 40),
        reason: 'discretionary',
      });
    }
  }

  stops.sort((a, b) => a.distance - b.distance);

  // Gộp các lần dừng quá gần nhau — người ta không dừng hai lần trong 20m.
  const merged: Stop[] = [];
  for (const stop of stops) {
    const previous = merged[merged.length - 1];
    if (previous && stop.distance - previous.distance < 20) {
      previous.duration += stop.duration;
    } else {
      merged.push({ ...stop });
    }
  }
  return merged;
}

/** Tổng thời gian dừng, giây. */
export function totalStopTime(stops: readonly Stop[]): number {
  return stops.reduce((sum, s) => sum + s.duration, 0);
}
