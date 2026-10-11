import type { GeoPoint, RoutePoint } from '../core/types';
import { pointAtDistance } from '../core/route';

/**
 * Chọn chỗ chèn waypoint khi người dùng click lên tuyến đã snap.
 *
 * Tách khỏi MapEditor để test được không cần trình duyệt.
 */

const METERS_PER_DEG_LAT = 110_540;
const METERS_PER_DEG_LON_EQUATOR = 111_320;

/**
 * Hai đoạn gần như cùng khoảng cách thì lấy đoạn sớm hơn. Tuyến đi–về chạy
 * trên cùng một con đường: chiều về có thể gần waypoint hơn chiều đi vài mét
 * chỉ do làm tròn, không có nghĩa waypoint thuộc chiều về.
 */
const TIE_TOLERANCE_M = 5;

export interface RouteProjection {
  /** Vị trí dọc tuyến của hình chiếu, mét tính từ đầu tuyến. */
  along: number;
  /** Khoảng cách từ điểm tới hình chiếu, mét. */
  offset: number;
  /** Chỉ số đoạn [segment, segment + 1] chứa hình chiếu. */
  segment: number;
}

/**
 * Chiếu một điểm lên tuyến, chỉ xét các đoạn từ `fromSegment` trở đi.
 *
 * Phép chiếu phẳng cục bộ (equirectangular) quanh chính điểm cần chiếu: sai
 * số không đáng kể ở cự ly vài km, rẻ hơn haversine nhiều.
 */
export function projectOntoRoute(
  route: readonly RoutePoint[],
  point: GeoPoint,
  fromSegment = 0,
): RouteProjection | null {
  if (route.length === 0) return null;
  if (route.length === 1) {
    return { along: route[0]!.distance, offset: 0, segment: 0 };
  }

  const kx = METERS_PER_DEG_LON_EQUATOR * Math.cos((point.lat * Math.PI) / 180);
  const ky = METERS_PER_DEG_LAT;

  const start = Math.max(0, Math.min(fromSegment, route.length - 2));
  const candidates: RouteProjection[] = [];
  let minOffset = Number.POSITIVE_INFINITY;
  for (let i = start; i < route.length - 1; i += 1) {
    const a = route[i]!;
    const b = route[i + 1]!;
    const ax = (a.lon - point.lon) * kx;
    const ay = (a.lat - point.lat) * ky;
    const dx = (b.lon - a.lon) * kx;
    const dy = (b.lat - a.lat) * ky;
    const lengthSq = dx * dx + dy * dy;
    // t: vị trí hình chiếu trên đoạn, kẹp về [0, 1].
    const t = lengthSq > 0 ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / lengthSq)) : 0;
    const px = ax + t * dx;
    const py = ay + t * dy;
    const offset = Math.hypot(px, py);
    candidates.push({ along: a.distance + t * (b.distance - a.distance), offset, segment: i });
    if (offset < minOffset) minOffset = offset;
  }

  // Các đoạn gần ngang mức gần nhất gom thành từng "lượt đi qua" liền nhau;
  // lấy lượt sớm nhất, trong lượt đó lấy đoạn gần nhất. Chỉ lấy "đoạn sớm
  // nhất trong ngưỡng" thì sai ở chính lượt đúng: đoạn kề trước cũng lọt ngưỡng.
  let best: RouteProjection | null = null;
  for (const candidate of candidates) {
    if (candidate.offset <= minOffset + TIE_TOLERANCE_M) {
      if (best === null || candidate.offset < best.offset) best = candidate;
    } else if (best !== null) {
      break;
    }
  }
  return best;
}

/**
 * Vị trí dọc tuyến của từng waypoint, không giảm.
 *
 * Mỗi waypoint chỉ được chiếu lên phần tuyến sau waypoint trước nó: tuyến
 * vòng có điểm đầu trùng điểm cuối, tuyến đi–về đi qua cùng một chỗ hai lần —
 * chiếu tự do thì hai waypoint có thể đổi chỗ cho nhau.
 */
export function waypointAlongDistances(
  route: readonly RoutePoint[],
  waypoints: readonly GeoPoint[],
): number[] {
  const out: number[] = [];
  let fromSegment = 0;
  let previous = 0;
  for (const wp of waypoints) {
    const projection = projectOntoRoute(route, wp, fromSegment);
    const along = Math.max(previous, projection?.along ?? previous);
    out.push(along);
    previous = along;
    if (projection) fromSegment = projection.segment;
  }
  return out;
}

/**
 * Chỉ số chèn waypoint mới khi click tại `click` trên tuyến đã snap.
 *
 * Tìm hai waypoint kẹp vị trí click theo quãng đường dọc tuyến; kết quả luôn
 * nằm giữa điểm đầu và điểm cuối (1…n−1) để chèn không làm đổi hai đầu tuyến.
 */
export function waypointInsertIndex(
  route: readonly RoutePoint[],
  waypoints: readonly GeoPoint[],
  click: GeoPoint,
): number {
  const n = waypoints.length;
  if (n < 2) return n;

  const clickProjection = projectOntoRoute(route, click);
  if (!clickProjection) return n - 1;

  const along = waypointAlongDistances(route, waypoints);
  // Waypoint đầu tiên nằm sau điểm click là chỗ chèn.
  let index = along.findIndex((a) => a > clickProjection.along);
  if (index < 0) index = n - 1;
  return Math.min(n - 1, Math.max(1, index));
}

/** Waypoint cách điểm cắt dưới mức này thì bỏ — trùng gần như điểm cắt, mét. */
const CUT_MIN_GAP_M = 5;

/**
 * Cắt tuyến ở quãng đường `distance` (mét, dọc tuyến): giữ các waypoint nằm
 * trước điểm cắt, thêm điểm cắt làm điểm cuối. Điểm cắt nằm ngay trên tuyến
 * cũ nên tìm đường lại vẫn đi đúng đoạn cũ — tuyến giữ hình, chỉ ngắn lại.
 *
 * `distance` không ngắn hơn tuyến thì trả nguyên waypoint.
 */
export function cutWaypointsAt(
  route: readonly RoutePoint[],
  waypoints: readonly GeoPoint[],
  distance: number,
): GeoPoint[] {
  const last = route[route.length - 1];
  if (!last || waypoints.length < 2 || !(distance > 0) || distance >= last.distance) {
    return [...waypoints];
  }
  const along = waypointAlongDistances(route, waypoints);
  // `along` không giảm nên phần giữ lại là một đoạn đầu; điểm 1 luôn giữ.
  const kept = waypoints.filter((_, i) => i === 0 || along[i]! < distance - CUT_MIN_GAP_M);
  const cut = pointAtDistance(route, distance);
  return [...kept, { lat: cut.lat, lon: cut.lon }];
}
