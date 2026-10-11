import type { RoutePoint } from './types';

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
