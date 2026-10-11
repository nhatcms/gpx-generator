import type { ActivityMode, GeoPoint } from '../../core/types';
import { createRng } from '../../core/models/random';
import {
  containsPoint,
  drawLoopShape,
  headingTowardCenter,
  planLoopWaypoints,
  refineRadius,
  type Bounds,
  type LoopShape,
} from '../../core/loop-planner';
import { snapWaypointsToPath } from '../../core/route';
import type { CacheStore } from '../cache';
import { routeWithCache } from './index';
import { RoutingError, type RoutingProvider } from './types';

export interface AutoRouteRequest {
  /** Vùng bản đồ đang xem; tuyến phải nằm trong đó. */
  bounds: Bounds;
  /** Điểm xuất phát do người dùng chấm. Bỏ trống thì lấy tâm vùng. */
  start?: GeoPoint | undefined;
  /** Quãng đường mong muốn, mét. */
  targetDistance: number;
  mode: ActivityMode;
  seed: number;
  signal?: AbortSignal | undefined;
}

export interface AutoRouteResult {
  /** Waypoint của **một** vòng tốt nhất, để đưa vào trình vẽ như người dùng tự chấm. */
  waypoints: GeoPoint[];
  /** Tổng quãng đường (một vòng × số vòng) theo engine, mét. */
  distance: number;
  /** Quãng đường một vòng theo engine, mét. */
  lapDistance: number;
  /** Số vòng chạy lặp lại trên tuyến — ghép phía client, không tìm đường lại. */
  laps: number;
  attempts: number;
  warnings: string[];
}

/** Sai lệch quãng đường chấp nhận được, dạng thập phân. */
export const DISTANCE_TOLERANCE = 0.03;

/** Số lượt gọi tìm đường tối đa cho một lần tự vẽ — giữ dưới quota 40 lượt/phút. */
export const MAX_ATTEMPTS = 5;

/** Mã lỗi ORS khi một điểm không snap được vào đường — sửa bằng cách dời điểm. */
const SNAP_ERROR_CODES = new Set(['2009', '2010']);

/**
 * Tự tìm một vòng chạy có quãng đường gần mục tiêu, nằm trong vùng đang xem.
 *
 * Mỗi lượt: dựng waypoint trên một đường tròn qua điểm xuất phát, hỏi engine
 * đường thật, so quãng đường đo được với mục tiêu rồi co/giãn bán kính. Dạng
 * vòng (hướng, lệch góc) giữ nguyên qua các lượt để quan hệ bán kính → quãng
 * đường còn gần tuyến tính; chỉ rút dạng mới khi engine không snap được điểm.
 *
 * Kết quả là **waypoint**, không phải geometry: tuyến sau đó đi qua đúng luồng
 * tìm đường và lấy độ cao như khi người dùng tự chấm, và họ vẫn kéo/xoá/chèn
 * điểm được.
 */
export async function planLoopRoute(
  provider: RoutingProvider,
  cache: CacheStore,
  req: AutoRouteRequest,
): Promise<AutoRouteResult> {
  if (req.targetDistance <= 0) {
    throw new RoutingError('Quãng đường phải lớn hơn 0.', 'BadDistance');
  }

  const rng = createRng(req.seed);
  const warnings: string[] = [];

  if (req.start && !containsPoint(req.bounds, req.start)) {
    warnings.push('Điểm xuất phát nằm ngoài vùng đang xem; tuyến sẽ bám quanh điểm đó.');
  }

  // Có điểm xuất phát thì kéo tâm vòng về phía rộng; không thì vòng tự lấy tâm
  // vùng làm tâm và hướng chỉ quyết định xuất phát nằm ở đâu trên vòng.
  const headingHint = req.start ? headingTowardCenter(req.start, req.bounds) : undefined;
  let shape: LoopShape = drawLoopShape(rng, headingHint);
  let radius: number | undefined;
  let laps: number | undefined;

  let best: {
    waypoints: GeoPoint[];
    distance: number;
    lapDistance: number;
    laps: number;
    error: number;
  } | null = null;
  let areaTooSmall = false;
  let attempts = 0;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    attempts = attempt + 1;
    const plan = planLoopWaypoints({
      start: req.start,
      bounds: req.bounds,
      targetDistance: req.targetDistance,
      shape,
      ...(radius !== undefined ? { radius } : {}),
      ...(laps !== undefined ? { laps } : {}),
    });
    areaTooSmall = areaTooSmall || plan.areaTooSmall;
    laps = plan.laps;

    // Chỉ tìm đường một vòng; tổng = một vòng × số vòng.
    let lapDistance: number;
    let geometry: GeoPoint[];
    try {
      const response = await routeWithCache(
        provider,
        {
          waypoints: plan.waypoints,
          mode: req.mode,
          ...(req.signal ? { signal: req.signal } : {}),
        },
        cache,
      );
      lapDistance = response.distance;
      geometry = response.geometry;
    } catch (err) {
      if (err instanceof RoutingError && SNAP_ERROR_CODES.has(err.code)) {
        // Một điểm rơi vào hồ, khu cấm… — rút dạng vòng khác và thử lại.
        shape = drawLoopShape(rng, headingHint);
        continue;
      }
      throw err;
    }

    const distance = lapDistance * plan.laps;
    const error = (distance - req.targetDistance) / req.targetDistance;
    if (!best || Math.abs(error) < Math.abs(best.error)) {
      // Điểm vòng tròn có thể rơi xuống hồ: dời về chỗ tuyến thật đi qua.
      best = { waypoints: snapWaypointsToPath(geometry, plan.waypoints), distance, lapDistance, laps: plan.laps, error };
    }
    if (Math.abs(error) <= DISTANCE_TOLERANCE) break;

    // Vùng đã chật mà tuyến vẫn ngắn thì giãn thêm cũng không ra gì.
    if (plan.areaTooSmall && error < 0) break;
    radius = refineRadius(plan.radius, distance, req.targetDistance);
  }

  if (!best) {
    throw new RoutingError(
      'Không dựng được vòng chạy trong vùng đang xem: các điểm thử đều không ' +
        'bám được vào đường. Kéo bản đồ tới khu có nhiều đường hơn hoặc chấm ' +
        'một điểm xuất phát sát đường rồi thử lại.',
      'NoLoop',
    );
  }

  if (areaTooSmall) {
    warnings.push(
      `Vùng đang xem quá nhỏ cho ${(req.targetDistance / 1000).toFixed(1)} km dù đã lặp ` +
        `${best.laps} vòng. Thu nhỏ bản đồ (zoom out) để có vòng rộng hơn.`,
    );
  } else if (best.laps > 1) {
    warnings.push(
      `Tuyến chạy ${best.laps} vòng ${(best.lapDistance / 1000).toFixed(2)} km để đủ quãng đường ` +
        'trong vùng đang xem. Thu nhỏ bản đồ nếu bạn muốn một vòng lớn hơn.',
    );
  }
  if (Math.abs(best.error) > DISTANCE_TOLERANCE) {
    warnings.push(
      `Tuyến tìm được dài ${(best.distance / 1000).toFixed(2)} km, lệch ` +
        `${(best.error * 100).toFixed(1)}% so với quãng đường bạn nhập. ` +
        'Kéo một vài điểm để chỉnh, hoặc bấm tự vẽ lại với hạt giống khác.',
    );
  }

  return {
    waypoints: best.waypoints,
    distance: best.distance,
    lapDistance: best.lapDistance,
    laps: best.laps,
    attempts,
    warnings,
  };
}
