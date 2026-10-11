import type { GeoPoint } from './types';

/** Bán kính Trái Đất trung bình (IUGG), mét. */
export const EARTH_RADIUS = 6_371_008.8;

const toRad = (deg: number): number => (deg * Math.PI) / 180;
const toDeg = (rad: number): number => (rad * 180) / Math.PI;

/**
 * Khoảng cách great-circle giữa hai điểm, mét.
 *
 * Haversine đủ chính xác ở quy mô một buổi tập (sai số dưới 0,5% so với
 * Vincenty) và rẻ hơn nhiều — nó chạy trên hàng chục nghìn điểm mỗi lần sinh.
 */
export function haversine(a: GeoPoint, b: GeoPoint): number {
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);

  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;

  return 2 * EARTH_RADIUS * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Góc phương vị từ `a` tới `b`, radian trong [0, 2π). */
export function bearing(a: GeoPoint, b: GeoPoint): number {
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const dLon = toRad(b.lon - a.lon);

  const y = Math.sin(dLon) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);

  return (Math.atan2(y, x) + 2 * Math.PI) % (2 * Math.PI);
}

/**
 * Điểm đích khi đi từ `from` theo phương vị `bearingRad` một quãng `meters`.
 *
 * Phase 3 dùng hàm này để dịch chuyển điểm khi thêm nhiễu GPS.
 */
export function destination(
  from: GeoPoint,
  bearingRad: number,
  meters: number,
): GeoPoint {
  const angular = meters / EARTH_RADIUS;
  const lat1 = toRad(from.lat);
  const lon1 = toRad(from.lon);

  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(angular) +
      Math.cos(lat1) * Math.sin(angular) * Math.cos(bearingRad),
  );
  const lon2 =
    lon1 +
    Math.atan2(
      Math.sin(bearingRad) * Math.sin(angular) * Math.cos(lat1),
      Math.cos(angular) - Math.sin(lat1) * Math.sin(lat2),
    );

  // Chuẩn hoá kinh độ về [-180, 180] để không trả ra giá trị ngoài miền khi
  // tuyến đi qua kinh tuyến 180.
  return { lat: toDeg(lat2), lon: ((toDeg(lon2) + 540) % 360) - 180 };
}

/** Mảng khoảng cách tích luỹ, phần tử đầu bằng 0. */
export function cumulativeDistance(points: readonly GeoPoint[]): number[] {
  const out: number[] = new Array(points.length);
  let total = 0;
  for (let i = 0; i < points.length; i += 1) {
    if (i > 0) total += haversine(points[i - 1]!, points[i]!);
    out[i] = total;
  }
  return out;
}

/** Tổng chiều dài của một chuỗi điểm, mét. */
export function totalDistance(points: readonly GeoPoint[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    total += haversine(points[i - 1]!, points[i]!);
  }
  return total;
}

/** Số mét trên mỗi độ vĩ tuyến. Không phụ thuộc vị trí ở mức xấp xỉ cầu. */
export const METERS_PER_DEG_LAT = (Math.PI * EARTH_RADIUS) / 180;

/**
 * Số mét trên mỗi độ kinh tuyến tại vĩ độ đã cho.
 *
 * Đây là hệ số `cos(lat)` mà mọi phép dịch chuyển theo trục đông–tây phải
 * chia cho: ở vĩ độ Việt Nam một độ kinh tuyến chỉ còn khoảng 103–110 km,
 * bỏ qua nó sẽ làm nhiễu theo trục đông–tây bị méo.
 */
export function metersPerDegLon(lat: number): number {
  return METERS_PER_DEG_LAT * Math.cos(toRad(lat));
}

/**
 * Chiếu một điểm về hệ toạ độ phẳng cục bộ (mét), lấy `origin` làm gốc.
 *
 * Dùng cho các phép đo khoảng cách ngắn — RDP, khoảng cách điểm tới đoạn —
 * nơi làm việc bằng hiệu độ sẽ cho ngưỡng méo theo vĩ độ và méo khác nhau
 * giữa hai trục.
 */
export function toLocalMeters(
  point: GeoPoint,
  origin: GeoPoint,
): { x: number; y: number } {
  return {
    x: (point.lon - origin.lon) * metersPerDegLon(origin.lat),
    y: (point.lat - origin.lat) * METERS_PER_DEG_LAT,
  };
}

/** Khoảng cách từ điểm tới đoạn thẳng `[a, b]`, mét. */
export function pointToSegmentDistance(
  p: GeoPoint,
  a: GeoPoint,
  b: GeoPoint,
): number {
  const pa = toLocalMeters(p, a);
  const ba = toLocalMeters(b, a);

  const lenSq = ba.x * ba.x + ba.y * ba.y;
  if (lenSq === 0) return Math.hypot(pa.x, pa.y);

  // Tham số chiếu, kẹp về [0, 1] để không chiếu ra ngoài hai đầu đoạn.
  const t = Math.max(0, Math.min(1, (pa.x * ba.x + pa.y * ba.y) / lenSq));
  return Math.hypot(pa.x - t * ba.x, pa.y - t * ba.y);
}

/** Khoảng cách nhỏ nhất từ điểm tới một polyline, mét. */
export function distanceToPolyline(
  p: GeoPoint,
  line: readonly GeoPoint[],
): number {
  if (line.length === 0) return Number.POSITIVE_INFINITY;
  if (line.length === 1) return haversine(p, line[0]!);

  let best = Number.POSITIVE_INFINITY;
  for (let i = 1; i < line.length; i += 1) {
    const d = pointToSegmentDistance(p, line[i - 1]!, line[i]!);
    if (d < best) best = d;
  }
  return best;
}

/**
 * Khoảng cách nhỏ nhất từ điểm tới phần polyline nằm trong khoảng quãng
 * đường `[from, to]`, mét.
 *
 * `cumulative` là quãng đường tích luỹ song song với `line`. Dùng khi đã biết
 * điểm thuộc đoạn nào của tuyến: quét cả tuyến cho mỗi trackpoint là O(n·m),
 * trên marathon mất hàng chục giây. Chỉ xét đoạn lân cận còn có nghĩa đúng hơn
 * ở tuyến đi–về: điểm phải nằm gần *đoạn của nó*, không phải gần chiều ngược lại.
 */
export function distanceToPolylineRange(
  p: GeoPoint,
  line: readonly GeoPoint[],
  cumulative: readonly number[],
  from: number,
  to: number,
): number {
  const n = line.length;
  if (n === 0) return Number.POSITIVE_INFINITY;
  if (n === 1) return haversine(p, line[0]!);

  // Đoạn đầu tiên có điểm cuối vượt `from`.
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cumulative[mid]! <= from) lo = mid;
    else hi = mid;
  }

  let best = Number.POSITIVE_INFINITY;
  for (let i = Math.max(1, lo + 1); i < n; i += 1) {
    const d = pointToSegmentDistance(p, line[i - 1]!, line[i]!);
    if (d < best) best = d;
    if (cumulative[i - 1]! > to) break;
  }
  return best;
}
