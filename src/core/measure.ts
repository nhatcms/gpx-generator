import type { GeoPoint, TrackPoint } from './types';
import { haversine } from './geo';

/**
 * Đo một file hoạt động theo cách Strava đo, đối chiếu với file đã tải lên:
 *
 *  - Quãng đường: tổng thô từng cặp điểm (4.630m → Strava 4,61km; 4.718m →
 *    4,71km). Làm mượt vị trí trước khi cộng làm hụt tới 8–15%.
 *  - Thời gian di chuyển: giây có tốc độ thô đạt ngưỡng đứng yên.
 *
 * Đây là ước lượng khớp với số liệu đo được, không phải thuật toán công bố.
 */

/**
 * Dưới tốc độ này (đo trên vệt đã làm mượt) thì coi là đứng yên, m/s — mặc
 * định cho chạy. Môn chậm (đi bộ, leo núi) dùng ngưỡng thấp hơn trong hồ sơ
 * môn: leo dốc 0,4 m/s vẫn là đang đi, không phải đứng nghỉ.
 */
export const MOVING_SPEED_THRESHOLD = 0.5;
/**
 * Strava coi là đứng yên ở tốc độ thô từng giây cao hơn ngưỡng danh nghĩa của
 * môn: chạy bộ ~0,75 m/s so với 0,5. Hệ số chỉ hiệu chỉnh trên số liệu chạy
 * bộ; các môn khác tỉ lệ theo, chưa có số Strava để đối chiếu.
 */
export const STRAVA_MOVING_FACTOR = 1.5;
/** Hai điểm cách nhau quá lâu thì khoảng đó không tính là di chuyển, giây. */
export const MAX_MOVING_GAP_SECONDS = 20;

interface GridPoint extends GeoPoint {
  t: number;
  elevation: number;
}

/** Nội suy chuỗi điểm về lưới 1 giây (file đã lọc RDP có khoảng trống). */
function toSecondGrid(points: readonly TrackPoint[]): { grid: GridPoint[]; gapAt: number[] } {
  const grid: GridPoint[] = [];
  /** Khoảng thời gian của cặp điểm gốc chứa mỗi giây — để nhận ra khoảng trống dài. */
  const gapAt: number[] = [];
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const ta = a.time.getTime() / 1000;
    const tb = b.time.getTime() / 1000;
    const span = tb - ta;
    for (let t = ta; t < tb; t += 1) {
      const u = span > 0 ? (t - ta) / span : 0;
      grid.push({
        lat: a.lat + (b.lat - a.lat) * u,
        lon: a.lon + (b.lon - a.lon) * u,
        elevation: a.elevation + (b.elevation - a.elevation) * u,
        t,
      });
      gapAt.push(span);
    }
  }
  const last = points[points.length - 1];
  if (last) {
    grid.push({ lat: last.lat, lon: last.lon, elevation: last.elevation, t: last.time.getTime() / 1000 });
    gapAt.push(0);
  }
  return { grid, gapAt };
}

export interface Measured {
  /** Quãng đường, mét. */
  distance: number;
  /** Thời gian di chuyển, giây. */
  movingTime: number;
  /** Quãng đường tích luỹ tại mỗi giây của lưới (để chia split). */
  cumulative: number[];
  /** Giây của lưới có được tính là đang di chuyển không. */
  moving: boolean[];
  grid: GridPoint[];
}

/** Đo quãng đường và thời gian di chuyển như nền tảng tập luyện. */
export function measureActivity(
  points: readonly TrackPoint[],
  movingThreshold = MOVING_SPEED_THRESHOLD,
): Measured {
  const { grid, gapAt } = toSecondGrid(points);
  const n = grid.length;
  const cumulative = new Array<number>(n).fill(0);
  const moving = new Array<boolean>(n).fill(false);
  let distance = 0;
  let movingTime = 0;
  for (let i = 1; i < n; i += 1) {
    // Quãng đường cộng thô từng cặp điểm của file (vệt nội suy 1 giây không
    // làm đổi tổng trên đoạn thẳng), vì đây là cách Strava cộng: file chạy đôi
    // 2026-11-02_A.gpx có tổng thô 4.718m, Strava hiện 4,71km — trong khi đo
    // trên vệt làm mượt chỉ ra 4.330m nên pace app báo (8:31) lệch pace
    // Strava (7:43) gần 10%. Vệt làm mượt chỉ còn dùng để nhận ra đứng yên.
    const step = haversine(grid[i - 1]!, grid[i]!);
    const dt = grid[i]!.t - grid[i - 1]!.t;
    // Thời gian di chuyển: tốc độ từng giây trên chuỗi thô phải đạt ngưỡng
    // (`STRAVA_MOVING_FACTOR` × ngưỡng của môn). Đối chiếu hai file đã tải lên
    // Strava (moving 36:44 và 36:22): ngưỡng 0,75 m/s cho 36:53 và 36:20 —
    // lệch dưới 0,5%; ngưỡng 0,5 trên vệt làm mượt (cách cũ) lệch gần 2%.
    // Bỏ lúc đứng yên và các khoảng trống dài
    // giữa hai điểm ghi (bỏ khoảng trên 20 giây cho 44:09, nền tảng hiện 44:36;
    // không bỏ thì 50:18).
    distance += step;
    const isMoving =
      dt > 0 && step / dt >= movingThreshold * STRAVA_MOVING_FACTOR && gapAt[i - 1]! <= MAX_MOVING_GAP_SECONDS;
    if (isMoving) movingTime += dt;
    cumulative[i] = distance;
    moving[i] = isMoving;
  }
  return { distance, movingTime, cumulative, moving, grid };
}

export interface Split {
  /** Số thứ tự km (1, 2, …); km cuối có thể không trọn. */
  index: number;
  /** Quãng đường của split, mét (1000 trừ split cuối). */
  distance: number;
  /** Thời gian di chuyển trong split, giây. */
  movingTime: number;
  /** Chênh độ cao cuối − đầu split, mét. */
  elevationChange: number;
}

/**
 * Chia hoạt động thành từng km theo quãng đường đo được, như bảng "Splits".
 * Split cuối dưới 50m thì gộp vào split trước — không ai đọc pace của 30m.
 */
export function computeSplits(
  points: readonly TrackPoint[],
  splitLength = 1000,
  movingThreshold = MOVING_SPEED_THRESHOLD,
): Split[] {
  const m = measureActivity(points, movingThreshold);
  const splits: Split[] = [];
  /** Chỉ số lưới nơi mỗi split bắt đầu. */
  const starts: number[] = [];
  let startIndex = 0;
  let movingStart = 0;
  let movingSoFar = 0;
  let next = splitLength;
  for (let i = 1; i < m.grid.length; i += 1) {
    if (m.moving[i]) movingSoFar += m.grid[i]!.t - m.grid[i - 1]!.t;
    if (m.cumulative[i]! >= next) {
      starts.push(startIndex);
      splits.push({
        index: splits.length + 1,
        distance: splitLength,
        movingTime: movingSoFar - movingStart,
        elevationChange: m.grid[i]!.elevation - m.grid[startIndex]!.elevation,
      });
      startIndex = i;
      movingStart = movingSoFar;
      next += splitLength;
    }
  }
  const rest = m.distance - (next - splitLength);
  const lastIndex = m.grid.length - 1;
  if (rest >= 50 || splits.length === 0) {
    splits.push({
      index: splits.length + 1,
      distance: rest,
      movingTime: movingSoFar - movingStart,
      elevationChange: m.grid[lastIndex]!.elevation - m.grid[startIndex]!.elevation,
    });
  } else if (rest > 0) {
    const prev = splits[splits.length - 1]!;
    prev.distance += rest;
    prev.movingTime += movingSoFar - movingStart;
    prev.elevationChange = m.grid[lastIndex]!.elevation - m.grid[starts[starts.length - 1]!]!.elevation;
  }
  return splits;
}
