import type { GeoPoint, TrackPoint } from './types';
import { pointToSegmentDistance } from './geo';

/**
 * Ramer–Douglas–Peucker trên một đoạn đóng [first, last].
 * Ghi chỉ số các điểm được giữ vào `keep`.
 */
function rdpSegment(
  points: readonly GeoPoint[],
  first: number,
  last: number,
  tolerance: number,
  keep: Set<number>,
): void {
  if (last <= first + 1) return;

  let maxDist = -1;
  let maxIndex = first;

  const a = points[first]!;
  const b = points[last]!;

  for (let i = first + 1; i < last; i += 1) {
    const d = pointToSegmentDistance(points[i]!, a, b);
    if (d > maxDist) {
      maxDist = d;
      maxIndex = i;
    }
  }

  if (maxDist > tolerance) {
    keep.add(maxIndex);
    rdpSegment(points, first, maxIndex, tolerance, keep);
    rdpSegment(points, maxIndex, last, tolerance, keep);
  }
}

/**
 * Thinning chuỗi trackpoint bằng RDP, mô phỏng Smart Recording của thiết bị thật.
 *
 * Mật độ điểm kết quả tự biến thiên theo hình dạng tuyến — dày ở khúc cua,
 * thưa ở đoạn thẳng — thay vì đều tăm tắp một điểm mỗi giây.
 *
 * Hàm chỉ **bỏ** điểm, không bao giờ dịch điểm: điểm sống sót giữ nguyên toạ độ
 * và timestamp gốc, nên timestamp vẫn là giây chẵn và pace giữa các điểm còn
 * lại vẫn đúng.
 *
 * `keepIndices` là bắt buộc chứ không phải tuỳ chọn. RDP thuần tuý hình học,
 * nó không biết gì về thời gian: trên một khoảng dừng các điểm dồn lại gần như
 * trùng nhau, RDP sẽ thấy chúng "nằm trên đường thẳng" và bỏ sạch, xoá luôn
 * bằng chứng của khoảng dừng và làm Strava tính sai moving time.
 */
/**
 * Chèn lại điểm gốc vào chuỗi đã thinning để không khoảng nào giữa hai điểm
 * liên tiếp dài quá `maxGapSeconds`. `thinned` phải là dãy con (cùng đối
 * tượng) của `original`.
 */
export function enforceMaxGap(
  original: readonly TrackPoint[],
  thinned: readonly TrackPoint[],
  maxGapSeconds: number,
): TrackPoint[] {
  if (maxGapSeconds <= 1) return [...original];
  const kept = new Set(thinned);
  const out: TrackPoint[] = [];
  let lastKept: TrackPoint | null = null;
  let lastSeen: TrackPoint | null = null;
  const gap = (a: TrackPoint, b: TrackPoint): number =>
    (b.time.getTime() - a.time.getTime()) / 1000;
  for (const p of original) {
    // Kiểm trước mọi điểm, kể cả điểm RDP giữ: tới được `p` mà vượt giới hạn
    // thì giữ điểm ngay trước nó (còn trong giới hạn) rồi tính tiếp từ đó.
    if (lastKept && lastSeen && lastSeen !== lastKept && gap(lastKept, p) > maxGapSeconds) {
      out.push(lastSeen);
      lastKept = lastSeen;
    }
    if (kept.has(p)) {
      out.push(p);
      lastKept = p;
    }
    lastSeen = p;
  }
  return out;
}

export function simplifyTrack(
  points: readonly TrackPoint[],
  toleranceMeters: number,
  keepIndices: ReadonlySet<number>,
): TrackPoint[] {
  if (toleranceMeters <= 0 || points.length <= 2) {
    return [...points];
  }

  const keep = new Set<number>();
  keep.add(0);
  keep.add(points.length - 1);
  for (const i of keepIndices) {
    if (i >= 0 && i < points.length) keep.add(i);
  }

  // Chia chuỗi thành các đoạn tại các chỉ số bắt buộc giữ, rồi chạy RDP độc lập
  // trên từng đoạn. Nếu chạy RDP một lần trên toàn chuỗi thì các điểm bắt buộc
  // vẫn được giữ, nhưng chúng không chặn được việc RDP nhìn xuyên qua chúng và
  // bỏ các điểm lân cận mang thông tin về khoảng dừng.
  const anchors = [...keep].sort((x, y) => x - y);
  for (let i = 1; i < anchors.length; i += 1) {
    rdpSegment(points, anchors[i - 1]!, anchors[i]!, toleranceMeters, keep);
  }

  const result: TrackPoint[] = [];
  for (let i = 0; i < points.length; i += 1) {
    if (keep.has(i)) result.push(points[i]!);
  }
  return result;
}
