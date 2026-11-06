import type { GeoPoint, RoutePoint } from './types';
import { haversine, toLocalMeters } from './geo';

/**
 * Chia đều tuyến sao cho không đoạn nào dài hơn `step` mét.
 *
 * Tuyến ORS có mật độ điểm rất không đều: dày ở khúc cua, thưa ở đoạn thẳng —
 * có đoạn vài trăm mét chỉ có hai điểm. Mọi bước sau tra dữ liệu theo quãng
 * đường (độ dốc, mặt đường, cửa sổ làm mượt), và một bộ lọc tính theo *số
 * điểm* trên chuỗi không đều sẽ phủ 30m ở chỗ này, 400m ở chỗ khác. Đo trên
 * cùng một tuyến, chỉ đổi mật độ điểm mà pace đoạn leo dốc lệch tới 30%.
 *
 * Giữ nguyên mọi đỉnh gốc — chúng là góc cua thật. Điểm chèn thêm mang
 * `surface`/`wayType` của đoạn chứa nó (thuộc tính của điểm đầu đoạn, theo
 * cách adapter routing trải dữ liệu).
 */
export function densifyRoute(route: readonly RoutePoint[], step = 2): RoutePoint[] {
  if (route.length < 2 || step <= 0) return [...route];

  const out: RoutePoint[] = [];
  for (let i = 0; i < route.length - 1; i += 1) {
    const a = route[i]!;
    const b = route[i + 1]!;
    out.push(a);

    const span = b.distance - a.distance;
    const pieces = Math.ceil(span / step);
    for (let k = 1; k < pieces; k += 1) {
      const t = k / pieces;
      const p: RoutePoint = {
        lat: a.lat + (b.lat - a.lat) * t,
        lon: a.lon + (b.lon - a.lon) * t,
        distance: a.distance + span * t,
      };
      if (a.elevation !== undefined) {
        p.elevation = a.elevation + ((b.elevation ?? a.elevation) - a.elevation) * t;
      }
      if (a.surface !== undefined) p.surface = a.surface;
      if (a.wayType !== undefined) p.wayType = a.wayType;
      out.push(p);
    }
  }
  out.push(route[route.length - 1]!);
  return out;
}

/**
 * Chỉ số `i` lớn nhất có `distances[i] <= d`, tìm nhị phân.
 *
 * `distances` phải tăng không giảm. `d` ngoài miền thì kẹp về hai đầu.
 */
export function indexAtDistance(distances: readonly number[], d: number): number {
  const n = distances.length;
  if (n === 0) return -1;
  if (d <= distances[0]!) return 0;
  if (d >= distances[n - 1]!) return n - 1;

  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (distances[mid]! <= d) lo = mid;
    else hi = mid;
  }
  return lo;
}

/**
 * Giá trị của chuỗi `values` (song song với `distances`) tại quãng đường `d`,
 * nội suy tuyến tính giữa hai điểm kẹp.
 */
export function valueAtDistance(
  distances: readonly number[],
  values: readonly number[],
  d: number,
): number {
  const i = indexAtDistance(distances, d);
  if (i < 0) return 0;
  const j = Math.min(values.length - 1, i + 1);
  const span = distances[j]! - distances[i]!;
  if (span <= 0) return values[i]!;
  const t = (d - distances[i]!) / span;
  return values[i]! + (values[j]! - values[i]!) * t;
}

/** Hai đầu tuyến cách nhau dưới mức này thì coi là vòng khép kín, mét. */
export const CLOSED_LOOP_TOLERANCE = 40;

/** Tuyến có khép vòng (điểm cuối về sát điểm đầu) không. */
export function isClosedLoop(route: readonly RoutePoint[]): boolean {
  const first = route[0];
  const last = route[route.length - 1];
  if (!first || !last || route.length < 3) return false;
  const dLat = (first.lat - last.lat) * 111_320;
  const dLon = (first.lon - last.lon) * 111_320 * Math.cos((first.lat * Math.PI) / 180);
  return Math.hypot(dLat, dLon) <= CLOSED_LOOP_TOLERANCE;
}

/**
 * Lặp một vòng khép kín `laps` lần, quãng đường cộng dồn liên tục.
 *
 * Chạy nhiều vòng quanh công viên là một tuyến, không phải nhiều tuyến: chuỗi
 * sinh cần một dãy điểm liền mạch để mệt mỏi, dao động pace và nhiễu GPS chạy
 * xuyên suốt cả buổi. Tuyến không khép vòng thì trả nguyên — nối đuôi vào đầu
 * sẽ tạo một cú nhảy.
 */
export function repeatRoute(route: readonly RoutePoint[], laps: number): RoutePoint[] {
  const count = Math.max(1, Math.floor(laps));
  if (count === 1 || !isClosedLoop(route)) return [...route];
  const lapLength = route[route.length - 1]!.distance;
  const out: RoutePoint[] = [...route];
  for (let lap = 1; lap < count; lap += 1) {
    // Bỏ điểm đầu của mỗi vòng sau — nó trùng điểm cuối vòng trước.
    for (let i = 1; i < route.length; i += 1) {
      const p = route[i]!;
      out.push({ ...p, distance: p.distance + lap * lapLength });
    }
  }
  return out;
}

/** Điểm nội suy trên tuyến tại quãng đường `d` (kẹp về hai đầu). */
export function pointAtDistance(
  route: readonly RoutePoint[],
  d: number,
  distances: readonly number[] = route.map((p) => p.distance),
): RoutePoint {
  const i = indexAtDistance(distances, d);
  const a = route[i]!;
  const b = route[Math.min(route.length - 1, i + 1)]!;
  const span = b.distance - a.distance;
  const t = span > 0 ? Math.min(1, Math.max(0, (d - a.distance) / span)) : 0;
  return { lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t, distance: d };
}

export interface RouteCoverage {
  /** Phần của một vòng tuyến có chạy qua — bản đồ vẽ đậm. */
  covered: RoutePoint[];
  /** Phần sau điểm về đích, không chạy tới — bản đồ vẽ mờ. Rỗng khi chạy hết. */
  uncovered: RoutePoint[];
  /** Điểm về đích. */
  finish: RoutePoint;
  /** Về đích ở vòng thứ mấy, từ 1. */
  finishLap: number;
  /** Quãng đường tại điểm về đích, mét — nhỏ hơn mục tiêu khi tuyến quá ngắn. */
  finishDistance: number;
}

/**
 * Buổi chạy phủ tới đâu trên tuyến: chuỗi sinh dừng đúng ở `target` mét (cắt
 * bớt tuyến dài, dừng giữa vòng cuối), nên bản đồ cũng phải thấy điểm dừng đó
 * — đổi số km thì điểm về đích dịch theo, tuyến không vẽ lại.
 *
 * `route` là **một** vòng; vòng khép kín thì lặp `laps` lần. Chạy quá một vòng
 * thì cả vòng đều có đi qua, chỉ điểm về đích nằm giữa vòng cuối.
 */
export function routeCoverage(
  route: readonly RoutePoint[],
  target: number,
  laps: number,
): RouteCoverage | null {
  const last = route[route.length - 1];
  if (route.length < 2 || !last || !(last.distance > 0) || !(target > 0)) return null;

  const lapLength = last.distance;
  const lapCount = isClosedLoop(route) ? Math.max(1, Math.floor(laps)) : 1;
  const finishDistance = Math.min(target, lapLength * lapCount);
  // Về đích đúng cuối vòng thì tính là vòng đó, không phải đầu vòng sau.
  const finishLap = Math.max(1, Math.ceil(finishDistance / lapLength - 1e-9));
  const offset = finishDistance - (finishLap - 1) * lapLength;

  const distances = route.map((p) => p.distance);
  const finish = pointAtDistance(route, offset, distances);
  if (finishLap > 1 || offset >= lapLength) {
    return { covered: [...route], uncovered: [], finish, finishLap, finishDistance };
  }

  const i = indexAtDistance(distances, offset);
  return {
    covered: [...route.slice(0, i + 1), finish],
    uncovered: [finish, ...route.slice(i + 1)],
    finish,
    finishLap,
    finishDistance,
  };
}

/** Waypoint đã nằm sát tuyến dưới mức này thì giữ nguyên toạ độ, mét. */
const SNAP_KEEP_M = 1;
/** Hai lượt đi qua gần ngang nhau thì lấy lượt sớm hơn, mét. */
const SNAP_TIE_M = 5;

/**
 * Dời waypoint về đúng chỗ tuyến đã tìm đi qua.
 *
 * Bộ tự vẽ đặt waypoint theo hình học (vòng tròn quanh tâm, dọc mép hồ) nên
 * điểm có thể rơi xuống hồ hay vào giữa khối nhà: engine vẫn kéo tuyến về
 * đường gần nhất, nhưng marker thì nằm lại ở toạ độ gốc — giữa hồ. Mỗi
 * waypoint chiếu lên phần tuyến từ chỗ waypoint trước trở đi (tuyến vòng,
 * tuyến đi–về đi qua một chỗ hai lần). Vòng khép kín thì vẫn khép.
 */
export function snapWaypointsToPath(path: readonly GeoPoint[], waypoints: readonly GeoPoint[]): GeoPoint[] {
  if (path.length < 2) return [...waypoints];
  const first = waypoints[0];
  const last = waypoints[waypoints.length - 1];
  const closed = waypoints.length >= 3 && first !== undefined && last !== undefined && haversine(first, last) < 1;

  let fromSegment = 0;
  const out = waypoints.map((wp) => {
    let best = { offset: Number.POSITIVE_INFINITY, segment: fromSegment, point: wp };
    for (let i = fromSegment; i < path.length - 1; i += 1) {
      const a = path[i]!;
      const b = path[i + 1]!;
      const p = toLocalMeters(wp, a);
      const d = toLocalMeters(b, a);
      const lengthSq = d.x * d.x + d.y * d.y;
      const t = lengthSq > 0 ? Math.max(0, Math.min(1, (p.x * d.x + p.y * d.y) / lengthSq)) : 0;
      const offset = Math.hypot(p.x - t * d.x, p.y - t * d.y);
      if (offset < best.offset - SNAP_TIE_M || (offset < best.offset && i - best.segment <= 1)) {
        best = { offset, segment: i, point: { lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t } };
      }
    }
    fromSegment = best.segment;
    return best.offset < SNAP_KEEP_M ? { lat: wp.lat, lon: wp.lon } : best.point;
  });
  if (closed) out[out.length - 1] = { ...out[0]! };
  return out;
}

/** Các độ dài (mét) kiểm tra hai bên điểm quay đầu; nhánh cụt phải khớp ở mọi mức. */
const SPUR_PROBES_M = [10, 20, 30, 40];
/** Hai nhánh đi và về cách nhau dưới mức này thì coi là cùng một đường, mét. */
const SPUR_MATCH_M = 15;

/**
 * Chỉ số các waypoint trung gian nằm ở mũi một nhánh cụt: tuyến đi tới đó rồi
 * quay về đúng đường cũ (ngõ cụt mà engine bị kéo vào vì điểm trung gian được
 * snap vào đó). Vòng chạy có nhánh nhô ra như vậy trông không tự nhiên.
 */
export function spurWaypointIndices(path: readonly GeoPoint[], waypoints: readonly GeoPoint[]): number[] {
  if (path.length < 3) return [];
  const cumulative = [0];
  for (let i = 1; i < path.length; i += 1) {
    cumulative.push(cumulative[i - 1]! + haversine(path[i - 1]!, path[i]!));
  }
  const total = cumulative[cumulative.length - 1]!;
  const pointAt = (s: number): GeoPoint => {
    const i = Math.min(path.length - 2, indexAtDistance(cumulative, s));
    const a = path[i]!;
    const b = path[i + 1]!;
    const span = cumulative[i + 1]! - cumulative[i]!;
    const t = span > 0 ? Math.min(1, (s - cumulative[i]!) / span) : 0;
    return { lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t };
  };

  const out: number[] = [];
  for (let w = 1; w < waypoints.length - 1; w += 1) {
    let nearest = 0;
    let best = Number.POSITIVE_INFINITY;
    for (let i = 0; i < path.length; i += 1) {
      const d = haversine(waypoints[w]!, path[i]!);
      if (d < best) {
        best = d;
        nearest = i;
      }
    }
    const s = cumulative[nearest]!;
    const isSpur = SPUR_PROBES_M.every(
      (d) => s - d >= 0 && s + d <= total && haversine(pointAt(s - d), pointAt(s + d)) < SPUR_MATCH_M,
    );
    if (isSpur) out.push(w);
  }
  return out;
}
