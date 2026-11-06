import type { ActivityMode, GeoPoint } from '../../core/types';
import { createRng } from '../../core/models/random';
import { planParkLoop, type ParkLoopStyle, type ParkOutline } from '../../core/park-loop';
import { snapWaypointsToPath, spurWaypointIndices } from '../../core/route';
import type { CacheStore } from '../cache';
import { routeWithCache } from './index';
import { RoutingError, type RoutingProvider } from './types';

export interface ParkRouteRequest {
  outline: ParkOutline;
  parkName: string;
  /** Tổng quãng đường mong muốn, mét — quyết định số vòng. */
  targetDistance: number;
  mode: ActivityMode;
  seed: number;
  /** Điểm xuất phát người dùng đã chấm, nếu có. */
  preferredStart?: GeoPoint | undefined;
  /** Chạy bên trong (công viên) hay vòng phía ngoài (quanh bờ hồ, quanh sân). */
  side?: 'inside' | 'outside';
  signal?: AbortSignal | undefined;
}

export interface ParkRouteResult {
  /** Waypoint của **một** vòng: cổng, các điểm quanh công viên, về cổng. */
  waypoints: GeoPoint[];
  /** Quãng đường một vòng theo engine, mét. */
  lapDistance: number;
  /** Số vòng để tổng gần quãng đường mong muốn nhất. */
  laps: number;
  warnings: string[];
}

/** Mã lỗi ORS khi một điểm không snap được vào đường. */
const SNAP_ERROR_CODES = new Set(['2009', '2010']);

/**
 * Các lượt thử. Lượt đầu là tuyến ngẫu nhiên (kiểu và độ sâu do hạt giống
 * chọn). Engine không bám được điểm nào (điểm rơi vào bãi cỏ, khu không có
 * lối đi) thì lùi về bám mép, nông dần — thử lại đúng tuyến ngẫu nhiên đó
 * sẽ hỏng ở đúng những điểm sâu cũ.
 */
const ATTEMPTS: readonly { inset: number; style?: ParkLoopStyle }[] = [
  { inset: 25 },
  { inset: 10, style: 'perimeter' },
  { inset: 0, style: 'perimeter' },
];

/** Số lượt bỏ điểm trung gian dẫn vào nhánh cụt rồi tìm đường lại. */
const MAX_SPUR_PASSES = 2;

/** Số vòng tối đa — quá mức này thì công viên quá nhỏ so với quãng đường. */
export const MAX_PARK_LAPS = 40;

/**
 * Tuyến chạy vòng quanh một công viên, lặp đủ số vòng cho quãng đường.
 *
 * Chỉ tìm đường cho một vòng (1–3 lượt gọi engine); số vòng tính từ chiều
 * dài vòng đó. Tuyến lặp được ghép phía client — engine không phải tìm đường
 * cho 10 vòng giống hệt nhau, và người dùng vẫn sửa được waypoint của một vòng.
 */
export async function planParkRoute(
  provider: RoutingProvider,
  cache: CacheStore,
  req: ParkRouteRequest,
): Promise<ParkRouteResult> {
  if (req.targetDistance <= 0) {
    throw new RoutingError('Quãng đường phải lớn hơn 0.', 'BadDistance');
  }

  let lastError: unknown = null;
  for (const attempt of ATTEMPTS) {
    // Cùng hạt giống cho mọi mức lùi: cổng xuất phát và chiều chạy giữ nguyên.
    // Trộn hạt giống bằng phép nhân băm: mulberry32 với các hạt giống liền
    // nhau cho số đầu tiên khá gần nhau, nên "vẽ lại" dễ ra đúng cổng cũ.
    const plan = planParkLoop(
      req.outline,
      { ...attempt, preferredStart: req.preferredStart, ...(req.side ? { side: req.side } : {}) },
      createRng(Math.imul(req.seed, 0x9e3779b1) >>> 0),
    );
    let lapDistance: number;
    let geometry: GeoPoint[];
    let waypoints = plan.waypoints;
    try {
      const find = (): ReturnType<typeof routeWithCache> =>
        routeWithCache(
          provider,
          { waypoints, mode: req.mode, ...(req.signal ? { signal: req.signal } : {}) },
          cache,
        );
      let response = await find();
      // Điểm trung gian bị snap vào ngõ cụt làm vòng có nhánh nhô ra rồi quay
      // về: bỏ các điểm đó và tìm đường lại (tối đa hai lượt).
      for (let pass = 0; pass < MAX_SPUR_PASSES; pass += 1) {
        const spurs = new Set(spurWaypointIndices(response.geometry, waypoints));
        if (spurs.size === 0 || waypoints.length - spurs.size < 4) break;
        waypoints = waypoints.filter((_, i) => !spurs.has(i));
        response = await find();
      }
      lapDistance = response.distance;
      geometry = response.geometry;
    } catch (err) {
      if (err instanceof RoutingError && SNAP_ERROR_CODES.has(err.code)) {
        lastError = err;
        continue;
      }
      throw err;
    }

    const warnings: string[] = [];
    // Đủ vòng để phủ quãng đường (thiếu dưới 3% vẫn tính là đủ — nhiễu GPS
    // bù phần đó). Buổi chạy dừng giữa vòng cuối, đúng ở số km đã nhập.
    const rawLaps = req.targetDistance / lapDistance;
    let laps = Math.max(1, Math.ceil(rawLaps * 0.97));
    if (laps > MAX_PARK_LAPS) {
      laps = MAX_PARK_LAPS;
      warnings.push(
        `${req.parkName} chỉ có vòng ${(lapDistance / 1000).toFixed(2)} km — cần hơn ` +
          `${MAX_PARK_LAPS} vòng cho quãng đường này. Đã giới hạn ${MAX_PARK_LAPS} vòng.`,
      );
    }
    // Engine đi vòng ra phố xa hơn hẳn chu vi: lối đi trong công viên không
    // liền mạch trên bản đồ.
    if (lapDistance > plan.perimeter * 2.5) {
      warnings.push(
        `Vòng tìm được dài ${(lapDistance / 1000).toFixed(2)} km, gấp nhiều lần chu vi ` +
          `${req.parkName} (${(plan.perimeter / 1000).toFixed(2)} km): lối đi trong công viên ` +
          'trên bản đồ có thể không liền mạch nên tuyến vòng ra phố. Kéo điểm để chỉnh.',
      );
    }
    const total = laps * lapDistance;
    if (total < req.targetDistance * 0.97) {
      warnings.push(
        `${laps} vòng × ${(lapDistance / 1000).toFixed(2)} km = ${(total / 1000).toFixed(2)} km, ` +
          'ngắn hơn quãng đường bạn nhập.',
      );
    }
    // Điểm lùi khỏi mép có thể nằm trên bãi cỏ, mặt nước: dời về chỗ tuyến đi qua.
    return { waypoints: snapWaypointsToPath(geometry, waypoints), lapDistance, laps, warnings };
  }

  throw new RoutingError(
    `Không tìm được lối đi quanh ${req.parkName}: các điểm quanh công viên đều không ` +
      'bám được vào đường trên bản đồ.' +
      (lastError instanceof Error ? ` (${lastError.message})` : ''),
    'NoParkLoop',
  );
}
