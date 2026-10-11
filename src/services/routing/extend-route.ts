import type { ActivityMode, GeoPoint } from '../../core/types';
import { destination } from '../../core/geo';
import { ROAD_DETOUR_FACTOR, refineRadius } from '../../core/loop-planner';
import { createRng, type Rng } from '../../core/models/random';
import { followOutline, type ParkOutline } from '../../core/park-loop';
import { snapWaypointsToPath } from '../../core/route';
import type { CacheStore } from '../cache';
import { routeWithCache } from './index';
import { DISTANCE_TOLERANCE } from './auto-route';
import { RoutingError, type RoutingProvider } from './types';

export interface RouteExtensionRequest {
  /** Điểm cuối tuyến hiện tại — đoạn mới đi tiếp từ đây. */
  from: GeoPoint;
  /** Hướng đang chạy ở cuối tuyến, radian (phương vị). */
  heading: number;
  /** Quãng đường cần thêm, mét. */
  distance: number;
  mode: ActivityMode;
  seed: number;
  /**
   * Ranh giới nơi tuyến đang chạy quanh (hồ, công viên đã chọn). Điểm cuối ở
   * sát ranh giới thì đi tiếp dọc theo nó; không thì đi thẳng về phía trước.
   */
  outline?: ParkOutline | undefined;
  /** Chạy phía ngoài ranh giới (quanh bờ hồ) hay bên trong (công viên). */
  side?: 'inside' | 'outside' | undefined;
  signal?: AbortSignal | undefined;
}

export interface RouteExtension {
  /** Waypoint nối tiếp sau điểm cuối tuyến (không gồm `from`). */
  waypoints: GeoPoint[];
  /** Quãng đường đoạn nối theo engine, mét. */
  distance: number;
  warnings: string[];
}

/** Số lượt gọi tìm đường tối đa cho một lần nối — giữ dưới quota. */
const MAX_EXTENSION_ATTEMPTS = 6;

/**
 * Độ lùi khỏi mép khi bám ranh giới, như lúc dựng vòng quanh công viên: điểm
 * rơi vào chỗ không có đường thì lùi sát mép dần.
 */
const OUTLINE_INSETS = [25, 10, 0];

/** Khoảng cách chim bay giữa hai waypoint mới, mét. */
const VIA_SPACING = 600;
const MAX_VIA_POINTS = 6;

/**
 * Lệch khỏi hướng đang chạy khi phía trước không có đường (sông, hồ, khu cấm):
 * thử thẳng trước, rồi chếch dần sang hai bên — không quay ngược lại.
 */
const HEADING_OFFSETS = [0, Math.PI / 6, -Math.PI / 6, Math.PI / 3, -Math.PI / 3, Math.PI / 2, -Math.PI / 2];

/** Mã lỗi ORS khi một điểm không snap được vào đường. */
const SNAP_ERROR_CODES = new Set(['2009', '2010']);

/**
 * Waypoint đi thẳng về phía trước `straight` mét (chim bay), chia đều, mỗi
 * điểm lệch nhẹ để tuyến không thành một đường kẻ thước.
 */
export function forwardWaypoints(
  from: GeoPoint,
  heading: number,
  straight: number,
  rng: Rng,
): GeoPoint[] {
  const count = Math.min(MAX_VIA_POINTS, Math.max(1, Math.ceil(straight / VIA_SPACING)));
  const points: GeoPoint[] = [];
  for (let k = 1; k <= count; k += 1) {
    const jitter = (rng.next() - 0.5) * (Math.PI / 9); // ±10°
    points.push(destination(from, heading + jitter, (straight * k) / count));
  }
  return points;
}

/** Một cách đặt waypoint mới theo tầm với (mét), kèm tầm với ban đầu. */
interface Planner {
  plan: (reach: number) => GeoPoint[];
  initialReach: number;
}

/**
 * Đoạn nối thêm để tuyến dài ra mà phần cũ giữ nguyên, đi tiếp từ điểm cuối:
 *  - tuyến đang chạy quanh hồ/công viên (điểm cuối sát ranh giới): đi tiếp
 *    **dọc ranh giới** đúng chiều đang chạy — bám đường ven hồ;
 *  - không thì đi thẳng **về phía trước** theo hướng đang chạy, phía trước
 *    không có đường thì chếch dần sang hai bên.
 *
 * Như tự vẽ vòng: hỏi engine đường thật, so quãng đường với phần cần thêm rồi
 * co/giãn tầm với. Cùng hạt giống thì ra cùng đoạn — gõ lại số km cũ không
 * nhảy sang đường khác.
 */
export async function planRouteExtension(
  provider: RoutingProvider,
  cache: CacheStore,
  req: RouteExtensionRequest,
): Promise<RouteExtension> {
  if (req.distance <= 0) {
    throw new RoutingError('Quãng đường nối thêm phải lớn hơn 0.', 'BadDistance');
  }

  const planners: Planner[] = [];
  const { outline } = req;
  const followsOutline =
    outline !== undefined &&
    followOutline(outline, { from: req.from, heading: req.heading, length: req.distance, side: req.side, inset: 0 }) !== null;
  if (followsOutline) {
    for (const inset of OUTLINE_INSETS) {
      planners.push({
        // Đường ven hồ chạy sát ranh giới: dài gần bằng quãng dọc ranh giới.
        plan: (reach) =>
          followOutline(outline, { from: req.from, heading: req.heading, length: reach, side: req.side, inset }) ?? [],
        initialReach: req.distance,
      });
    }
  }
  HEADING_OFFSETS.forEach((offset, i) => {
    planners.push({
      plan: (reach) =>
        // Hạt giống theo hướng thử: co/giãn tầm với giữ nguyên dáng đoạn nối.
        forwardWaypoints(req.from, req.heading + offset, reach, createRng((Math.imul(req.seed, 0x9e3779b1) ^ i) >>> 0)),
      initialReach: req.distance / ROAD_DETOUR_FACTOR,
    });
  });

  let best: { waypoints: GeoPoint[]; distance: number; error: number; alongOutline: boolean } | null = null;
  let calls = 0;
  planning: for (const [index, planner] of planners.entries()) {
    let reach = planner.initialReach;
    while (calls < MAX_EXTENSION_ATTEMPTS) {
      calls += 1;
      const waypoints = planner.plan(reach);
      if (waypoints.length === 0) break;
      let distance: number;
      let geometry: GeoPoint[];
      try {
        const response = await routeWithCache(
          provider,
          { waypoints: [req.from, ...waypoints], mode: req.mode, ...(req.signal ? { signal: req.signal } : {}) },
          cache,
        );
        distance = response.distance;
        geometry = response.geometry;
      } catch (err) {
        // Điểm rơi vào chỗ không có đường: thử cách đặt điểm kế tiếp.
        if (err instanceof RoutingError && SNAP_ERROR_CODES.has(err.code)) continue planning;
        throw err;
      }

      const error = (distance - req.distance) / req.distance;
      if (!best || Math.abs(error) < Math.abs(best.error)) {
        // Điểm mới dời về chỗ tuyến thật đi qua (bỏ điểm đầu — là điểm cuối tuyến cũ).
        const snapped = snapWaypointsToPath(geometry, [req.from, ...waypoints]).slice(1);
        best = { waypoints: snapped, distance, error, alongOutline: followsOutline && index < OUTLINE_INSETS.length };
      }
      if (Math.abs(error) <= DISTANCE_TOLERANCE) break planning;
      reach = refineRadius(reach, distance, req.distance);
    }
    // Đã tìm được đường (dù chưa khớp hẳn) thì giữ cách đặt điểm này.
    if (best) break;
  }

  if (!best) {
    throw new RoutingError(
      'Không tìm được đường đi tiếp từ điểm cuối tuyến: phía trước không có lối đi ' +
        'trên bản đồ. Kéo điểm cuối tới chỗ có đường rồi thử lại.',
      'NoExtension',
    );
  }

  const warnings: string[] = [];
  if (followsOutline && !best.alongOutline) {
    warnings.push('Không bám được đường ven ranh giới — đoạn nối thêm đi thẳng về phía trước.');
  }
  if (Math.abs(best.error) > DISTANCE_TOLERANCE) {
    warnings.push(
      `Đoạn nối thêm dài ${(best.distance / 1000).toFixed(2)} km, lệch ` +
        `${(best.error * 100).toFixed(1)}% so với phần cần thêm ` +
        `${(req.distance / 1000).toFixed(2)} km. Kéo điểm cuối để chỉnh.`,
    );
  }
  return { waypoints: best.waypoints, distance: best.distance, warnings };
}
