import type { GeoPoint } from '../types';
import { metersPerDegLon, METERS_PER_DEG_LAT } from '../geo';

/**
 * Giới hạn động học của một môn.
 *
 * Mô hình pace cho tốc độ "muốn đi" ở từng vị trí; cơ thể và chiếc xe không
 * đổi tốc độ tức thì. Người chạy cần vài giây để lấy lại nhịp sau đèn đỏ, xe
 * đạp phanh mạnh hơn nhiều so với tăng tốc, và không ai vào cua gắt ở tốc độ
 * đường thẳng.
 */
export interface KinematicParams {
  /** Gia tốc tối đa khi tăng tốc, m/s². */
  accel: number;
  /** Gia tốc tối đa khi giảm tốc, m/s². */
  brake: number;
  /** Gia tốc hướng tâm tối đa khi vào cua, m/s². */
  lateralAccel: number;
}

/** Không xét độ cong nhỏ hơn mức này — sai số số học trên đoạn thẳng. */
const MIN_CURVATURE = 1e-4;

/**
 * Độ cong tuyệt đối (1/bán kính) tại mỗi điểm của một chuỗi điểm, 1/m.
 *
 * Tính bằng góc đổi hướng chia cho quãng đường trên cửa sổ ±`window` mét, để
 * nhiễu hình học ở mức vài chục cm không tạo độ cong giả.
 */
export function curvatureAlong(
  points: readonly GeoPoint[],
  distances: readonly number[],
  window = 2,
): number[] {
  const n = points.length;
  const out = new Array<number>(n).fill(0);
  if (n < 3) return out;

  const origin = points[0]!;
  const kx = metersPerDegLon(origin.lat);
  const xs = points.map((p) => (p.lon - origin.lon) * kx);
  const ys = points.map((p) => (p.lat - origin.lat) * METERS_PER_DEG_LAT);

  let a = 0;
  let b = 0;
  for (let i = 0; i < n; i += 1) {
    while (a < i && distances[i]! - distances[a]! > window) a += 1;
    if (b < i) b = i;
    while (b < n - 1 && distances[b]! - distances[i]! < window) b += 1;
    if (a === i || b === i) continue;

    const h1 = Math.atan2(ys[i]! - ys[a]!, xs[i]! - xs[a]!);
    const h2 = Math.atan2(ys[b]! - ys[i]!, xs[b]! - xs[i]!);
    let turn = h2 - h1;
    while (turn > Math.PI) turn -= 2 * Math.PI;
    while (turn < -Math.PI) turn += 2 * Math.PI;
    const span = (distances[b]! - distances[a]!) / 2;
    if (span > 0) out[i] = Math.abs(turn) / span;
  }
  return out;
}

export interface SpeedConstraints {
  /** Vị trí (quãng đường) phải dừng hẳn. */
  stopDistances: readonly number[];
  /** Tốc độ lúc xuất phát, m/s. */
  startSpeed: number;
  /** Tốc độ ở điểm cuối, m/s. */
  endSpeed: number;
}

/**
 * Áp giới hạn động học lên chuỗi tốc độ mục tiêu trên lưới quãng đường.
 *
 * Ba bước:
 *  1. Trần tốc độ cua v ≤ √(a_ngang / κ).
 *  2. Ràng buộc điểm: dừng hẳn ở điểm dừng, xuất phát từ đứng yên.
 *  3. Quét xuôi theo gia tốc tăng, quét ngược theo gia tốc phanh — phương
 *     pháp lập hồ sơ tốc độ chuẩn của xe tự hành: kết quả là tốc độ lớn nhất
 *     không vượt mục tiêu ở đâu cả mà vẫn tôn trọng mọi giới hạn gia tốc.
 */
export function applyKinematics(
  distances: readonly number[],
  target: readonly number[],
  curvature: readonly number[],
  params: KinematicParams,
  constraints: SpeedConstraints,
): number[] {
  const n = target.length;
  const v = new Array<number>(n);

  for (let i = 0; i < n; i += 1) {
    let cap = target[i]!;
    const k = curvature[i]!;
    if (k > MIN_CURVATURE) cap = Math.min(cap, Math.sqrt(params.lateralAccel / k));
    v[i] = cap;
  }

  // Điểm dừng: điểm lưới đầu tiên không trước vị trí dừng.
  let s = 0;
  const stops = [...constraints.stopDistances].sort((a, b) => a - b);
  for (let i = 0; i < n && s < stops.length; i += 1) {
    while (s < stops.length && distances[i]! >= stops[s]!) {
      v[i] = 0;
      s += 1;
    }
  }
  if (n > 0) {
    v[0] = Math.min(v[0]!, constraints.startSpeed);
    v[n - 1] = Math.min(v[n - 1]!, constraints.endSpeed);
  }

  // v² = v₀² + 2·a·Δs
  for (let i = 1; i < n; i += 1) {
    const ds = distances[i]! - distances[i - 1]!;
    const reachable = Math.sqrt(v[i - 1]! ** 2 + 2 * params.accel * ds);
    if (v[i]! > reachable) v[i] = reachable;
  }
  for (let i = n - 2; i >= 0; i -= 1) {
    const ds = distances[i + 1]! - distances[i]!;
    const stoppable = Math.sqrt(v[i + 1]! ** 2 + 2 * params.brake * ds);
    if (v[i]! > stoppable) v[i] = stoppable;
  }
  return v;
}

/**
 * Tốc độ tại quãng đường `d` từ hồ sơ tốc độ trên lưới.
 *
 * Nội suy tuyến tính **v²** chứ không phải v: với gia tốc không đổi, v² tuyến
 * tính theo quãng đường. Nội suy v làm tốc độ ngay sau điểm dừng nhỏ hơn thật
 * nhiều lần, và người chạy bò ra khỏi đèn đỏ.
 */
export function speedFromProfile(
  distances: readonly number[],
  speeds: readonly number[],
  hint: { index: number },
  d: number,
): number {
  const n = distances.length;
  let i = Math.min(Math.max(0, hint.index), n - 1);
  while (i > 0 && distances[i]! > d) i -= 1;
  while (i < n - 2 && distances[i + 1]! <= d) i += 1;
  hint.index = i;

  const j = Math.min(n - 1, i + 1);
  const span = distances[j]! - distances[i]!;
  if (span <= 0) return speeds[i]!;
  const t = Math.max(0, Math.min(1, (d - distances[i]!) / span));
  const v2 = speeds[i]! ** 2 + (speeds[j]! ** 2 - speeds[i]! ** 2) * t;
  return Math.sqrt(Math.max(0, v2));
}
