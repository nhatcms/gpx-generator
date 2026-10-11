import type { GeoPoint } from './types';
import { destination, haversine, metersPerDegLon, METERS_PER_DEG_LAT } from './geo';
import type { Rng } from './models/random';

/**
 * Hình học cho việc tự vẽ một vòng chạy trong vùng bản đồ đang xem.
 *
 * Ý tưởng: người chạy xuất phát từ một điểm, đi một vòng rồi về chỗ cũ. Vòng
 * đó xấp xỉ bằng một đường tròn đi qua điểm xuất phát; đặt vài điểm trung
 * gian trên đường tròn, để engine tìm đường nối chúng theo đường thật. Chu
 * vi đường tròn nhân với hệ số đường vòng cho quãng đường kỳ vọng, và sau mỗi
 * lần tìm đường thật, bán kính được hiệu chỉnh theo tỉ lệ sai lệch.
 *
 * Hai cách neo vòng vào vùng đang xem:
 *  - Người dùng đã chấm điểm xuất phát: đường tròn đi qua điểm đó, tâm lệch
 *    về phía có nhiều chỗ nhất.
 *  - Chưa chấm: đường tròn lấy tâm là tâm vùng — tận dụng trọn màn hình — và
 *    điểm xuất phát là một điểm trên đường tròn.
 *
 * Module này thuần hình học — không gọi dịch vụ — để test được không cần mạng.
 */

export interface Bounds {
  south: number;
  west: number;
  north: number;
  east: number;
}

/**
 * Đường thật dài hơn chu vi đa giác nối các điểm trung gian, vì đường không
 * đi thẳng giữa hai điểm. Đo trên lưới phố Sài Gòn khoảng 1,2–1,3; vòng hiệu
 * chỉnh sẽ sửa phần sai lệch còn lại.
 */
export const ROAD_DETOUR_FACTOR = 1.25;

/** Số điểm trung gian trên vòng. Ba điểm đủ ép thành vòng, nhiều hơn dễ gấp khúc. */
export const VIA_POINT_COUNT = 3;

/**
 * Tối đa số vòng lặp lại khi vùng đang xem quá nhỏ so với quãng đường. Vòng
 * lặp ghép phía client (không tốn lượt tìm đường) nên trần này chỉ để vòng
 * không co lại thành vài chục mét.
 */
export const MAX_LAPS = 20;

/** Dạng ngẫu nhiên của vòng — rút một lần, giữ nguyên qua các vòng hiệu chỉnh bán kính. */
export interface LoopShape {
  /** Phương vị từ điểm xuất phát tới tâm vòng, radian. */
  heading: number;
  /** +1 đi ngược chiều kim đồng hồ quanh tâm, −1 thuận chiều. */
  direction: 1 | -1;
  /** Lệch góc của từng điểm trung gian, radian. */
  angleJitter: number[];
  /** Hệ số nhân bán kính của từng điểm trung gian, quanh 1. */
  radiusJitter: number[];
}

export interface LoopPlan {
  start: GeoPoint;
  radius: number;
  laps: number;
  /**
   * Waypoint của **một** vòng: xuất phát, các điểm trung gian, về xuất phát.
   * Số vòng tách riêng ở `laps` — tuyến lặp được ghép sau khi tìm đường một vòng.
   */
  waypoints: GeoPoint[];
  /** Vùng không đủ chỗ cho quãng đường kể cả khi lặp MAX_LAPS vòng. */
  areaTooSmall: boolean;
}

export function boundsCenter(bounds: Bounds): GeoPoint {
  return {
    lat: (bounds.south + bounds.north) / 2,
    lon: (bounds.west + bounds.east) / 2,
  };
}

export function containsPoint(bounds: Bounds, p: GeoPoint): boolean {
  return p.lat >= bounds.south && p.lat <= bounds.north && p.lon >= bounds.west && p.lon <= bounds.east;
}

export function clampToBounds(bounds: Bounds, p: GeoPoint): GeoPoint {
  return {
    lat: Math.min(bounds.north, Math.max(bounds.south, p.lat)),
    lon: Math.min(bounds.east, Math.max(bounds.west, p.lon)),
  };
}

/** Rút dạng vòng từ PRNG. `headingHint` kéo tâm vòng về phía có nhiều chỗ nhất. */
export function drawLoopShape(rng: Rng, headingHint?: number): LoopShape {
  const heading =
    headingHint === undefined
      ? rng.next() * 2 * Math.PI
      : headingHint + (rng.next() - 0.5) * (Math.PI / 2);
  const angleJitter: number[] = [];
  const radiusJitter: number[] = [];
  for (let i = 0; i < VIA_POINT_COUNT; i += 1) {
    angleJitter.push((rng.next() - 0.5) * (Math.PI / 6)); // ±15°
    radiusJitter.push(1 + (rng.next() - 0.5) * 0.3); // ±15%
  }
  return { heading, direction: rng.next() < 0.5 ? 1 : -1, angleJitter, radiusJitter };
}

/**
 * Bán kính lớn nhất để đường tròn qua `start`, tâm lệch theo `heading`, còn
 * nằm trọn trong vùng.
 *
 * Trong hệ mét cục bộ lấy `start` làm gốc, tâm là r·(ux, uy) và đường tròn
 * chiếm [r·ux − r, r·ux + r] theo trục x; ràng buộc với mỗi cạnh là tuyến
 * tính theo r nên có nghiệm đóng.
 */
export function radiusLimit(start: GeoPoint, bounds: Bounds, heading: number): number {
  const mPerLon = metersPerDegLon(start.lat);
  const xMin = (bounds.west - start.lon) * mPerLon;
  const xMax = (bounds.east - start.lon) * mPerLon;
  const yMin = (bounds.south - start.lat) * METERS_PER_DEG_LAT;
  const yMax = (bounds.north - start.lat) * METERS_PER_DEG_LAT;

  const ux = Math.sin(heading);
  const uy = Math.cos(heading);

  let limit = Number.POSITIVE_INFINITY;
  const constrain = (room: number, coefficient: number): void => {
    // room ≥ 0 là khoảng trống tới cạnh; coefficient = u ± 1 ∈ [0, 2].
    if (coefficient > 1e-9) limit = Math.min(limit, Math.max(0, room) / coefficient);
  };
  constrain(xMax, ux + 1);
  constrain(-xMin, 1 - ux);
  constrain(yMax, uy + 1);
  constrain(-yMin, 1 - uy);
  return Number.isFinite(limit) ? limit : 0;
}

/** Phương vị từ `start` tới tâm vùng — hướng có nhiều chỗ nhất khi start lệch tâm. */
export function headingTowardCenter(start: GeoPoint, bounds: Bounds): number | undefined {
  const center = boundsCenter(bounds);
  // Gần tâm thì không có hướng ưu tiên: để ngẫu nhiên.
  if (haversine(start, center) < 50) return undefined;
  const dx = (center.lon - start.lon) * metersPerDegLon(start.lat);
  const dy = (center.lat - start.lat) * METERS_PER_DEG_LAT;
  return Math.atan2(dx, dy);
}

/** Bán kính lớn nhất để đường tròn tâm `center` nằm trọn trong vùng. */
export function centeredRadiusLimit(center: GeoPoint, bounds: Bounds): number {
  const mPerLon = metersPerDegLon(center.lat);
  return Math.max(
    0,
    Math.min(
      (bounds.east - center.lon) * mPerLon,
      (center.lon - bounds.west) * mPerLon,
      (bounds.north - center.lat) * METERS_PER_DEG_LAT,
      (center.lat - bounds.south) * METERS_PER_DEG_LAT,
    ),
  );
}

/** Bán kính cho quãng đường kỳ vọng một vòng. */
export function radiusForDistance(lapDistance: number): number {
  return lapDistance / (2 * Math.PI * ROAD_DETOUR_FACTOR);
}

export interface PlanLoopOptions {
  /** Điểm xuất phát người dùng chấm. Bỏ trống thì vòng lấy tâm vùng làm tâm. */
  start?: GeoPoint | undefined;
  bounds: Bounds;
  targetDistance: number;
  shape: LoopShape;
  /** Bán kính ép tường minh (vòng hiệu chỉnh). Bỏ trống thì suy từ quãng đường. */
  radius?: number;
  /** Số vòng ép tường minh. Bỏ trống thì suy từ bán kính và vùng. */
  laps?: number;
}

/**
 * Dựng waypoint cho một vòng. Nếu vùng không đủ chỗ cho một vòng dài bằng
 * quãng đường mục tiêu, chia thành nhiều vòng giống nhau — người chạy quanh
 * khu phố nhiều vòng là chuyện bình thường.
 */
export function planLoopWaypoints(options: PlanLoopOptions): LoopPlan {
  const { bounds, targetDistance, shape } = options;
  const viewCenter = boundsCenter(bounds);
  // Chừa 10% biên để điểm trung gian sau khi snap vào đường không văng ra ngoài.
  const limit =
    (options.start
      ? radiusLimit(options.start, bounds, shape.heading)
      : centeredRadiusLimit(viewCenter, bounds)) * 0.9;

  let laps = options.laps ?? 1;
  let radius = options.radius ?? radiusForDistance(targetDistance / laps);
  let areaTooSmall = false;

  if (options.laps === undefined && radius > limit && limit > 0) {
    laps = Math.min(MAX_LAPS, Math.ceil(radius / limit));
    radius = options.radius ?? radiusForDistance(targetDistance / laps);
  }
  if (radius > limit) {
    areaTooSmall = options.radius === undefined;
    radius = limit;
  }

  // Góc của điểm xuất phát nhìn từ tâm: đối diện hướng từ xuất phát tới tâm.
  const startAngle = shape.heading + Math.PI;
  const center = options.start ? destination(options.start, shape.heading, radius) : viewCenter;
  const start = options.start ?? destination(center, startAngle, radius);

  const vias: GeoPoint[] = [];
  for (let i = 0; i < VIA_POINT_COUNT; i += 1) {
    const fraction = (i + 1) / (VIA_POINT_COUNT + 1);
    const angle =
      startAngle + shape.direction * (fraction * 2 * Math.PI + shape.angleJitter[i]!);
    const r = radius * shape.radiusJitter[i]!;
    vias.push(clampToBounds(bounds, destination(center, angle, r)));
  }

  const waypoints: GeoPoint[] = [start, ...vias, start];

  return { start, radius, laps, waypoints, areaTooSmall };
}

/**
 * Bán kính mới sau khi biết quãng đường thật của vòng vừa tìm.
 *
 * Quan hệ gần tuyến tính nên nhân theo tỉ lệ; giảm bước một chút để không
 * dao động quanh mục tiêu khi mạng đường không đều.
 */
export function refineRadius(radius: number, measured: number, target: number): number {
  if (measured <= 0) return radius;
  const ratio = target / measured;
  return radius * (1 + (ratio - 1) * 0.85);
}

/** Nửa cạnh tối thiểu của vùng quanh địa điểm chỉ có toạ độ điểm, mét. */
const POINT_MIN_HALF_SPAN = 270;

/**
 * Vùng để tự vẽ vòng quanh một điểm: đủ rộng cho một vòng dài bằng quãng
 * đường (bán kính vòng ≈ quãng đường / 2π, thêm 30% cho đường vòng vèo) —
 * không thì 10 km bị nhồi vào ô 540m thành hàng chục vòng nhỏ.
 */
export function boundsAround(center: GeoPoint, targetDistance: number): Bounds {
  const half = Math.max(POINT_MIN_HALF_SPAN, (targetDistance / (2 * Math.PI)) * 1.3);
  const dLat = half / 111_320;
  const dLon = half / (111_320 * Math.cos((center.lat * Math.PI) / 180));
  return { south: center.lat - dLat, west: center.lon - dLon, north: center.lat + dLat, east: center.lon + dLon };
}

