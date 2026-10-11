/**
 * Kiểu di chuyển và độ trễ phản ứng với địa hình.
 *
 * Hai hiện tượng mô hình pace "giữ nỗ lực không đổi" bỏ sót:
 *
 * - **Trễ.** Người chạy không đổi pace đúng ở chân dốc: họ còn đà, nỗ lực
 *   tăng dần trong vài chục mét, và sau đỉnh dốc còn chậm thêm một quãng để
 *   hồi sức. Áp hệ số dốc tức thì cho ra pace gãy khúc đúng ở mép dốc.
 * - **Đổi kiểu.** Ở dốc gắt người chạy chuyển hẳn sang đi bộ nhanh, người đạp
 *   xe xuống dắt bộ — một bước nhảy rời rạc về tốc độ và nhịp bước, không phải
 *   chạy chậm dần tới 25% tốc độ.
 */
export interface LocomotionParams {
  /** Hằng số thời gian phản ứng với thay đổi độ dốc, giây. */
  gradeLagSeconds: number;
  /** Độ dốc (đã lọc) bắt đầu chuyển sang đi bộ/dắt xe. */
  walkEnterGrade: number;
  /** Độ dốc trở lại kiểu chính. Thấp hơn ngưỡng vào để không bật tắt liên tục. */
  walkExitGrade: number;
  /** Tốc độ đi bộ/dắt xe trên đường bằng, m/s. */
  walkFlatSpeed: number;
  /** Quãng tối thiểu mỗi lần đổi kiểu, mét. */
  minSegment: number;
}

/** Kiểu chính của môn (chạy, đạp) hay kiểu phụ (đi bộ, dắt xe). */
export type Gait = 'primary' | 'walk';

/**
 * Bộ lọc nhân quả theo quãng đường: giá trị đầu ra đuổi theo đầu vào với
 * quãng đặc trưng `lagMeters`. Nhân quả vì người ta phản ứng *sau* khi gặp
 * dốc, không đoán trước.
 */
export function lagFilter(
  distances: readonly number[],
  values: readonly number[],
  lagMeters: number,
): number[] {
  const n = values.length;
  const out = new Array<number>(n);
  if (n === 0) return out;
  out[0] = values[0]!;
  for (let i = 1; i < n; i += 1) {
    if (lagMeters <= 0) {
      out[i] = values[i]!;
      continue;
    }
    const ds = distances[i]! - distances[i - 1]!;
    const alpha = 1 - Math.exp(-ds / lagMeters);
    out[i] = out[i - 1]! + (values[i]! - out[i - 1]!) * alpha;
  }
  return out;
}

/**
 * Hệ số tốc độ đi bộ theo độ dốc so với đường bằng — hàm Tobler
 * (6·e^(−3,5·|g + 0,05|) km/h), chuẩn hoá về 1 ở độ dốc 0.
 */
export function toblerFactor(grade: number): number {
  return Math.exp(-3.5 * Math.abs(grade + 0.05)) / Math.exp(-3.5 * 0.05);
}

/**
 * Kiểu di chuyển tại mỗi điểm, có trễ (hysteresis) và quãng tối thiểu.
 *
 * Chỉ chuyển kiểu khi lên dốc: xuống dốc gắt người ta vẫn chạy (chậm lại), và
 * phần chậm lại đó đã nằm trong mô hình tốc độ theo dốc.
 */
export function planGaits(
  distances: readonly number[],
  grades: readonly number[],
  params: LocomotionParams,
): Gait[] {
  const n = grades.length;
  const out = new Array<Gait>(n).fill('primary');
  if (params.walkEnterGrade <= 0) return out;

  let walking = false;
  let since = distances[0] ?? 0;
  for (let i = 0; i < n; i += 1) {
    const d = distances[i]!;
    const g = grades[i]!;
    if (d - since >= params.minSegment) {
      if (!walking && g >= params.walkEnterGrade) {
        walking = true;
        since = d;
      } else if (walking && g <= params.walkExitGrade) {
        walking = false;
        since = d;
      }
    }
    out[i] = walking ? 'walk' : 'primary';
  }
  return out;
}
