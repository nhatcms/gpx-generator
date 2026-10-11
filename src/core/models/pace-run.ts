/** Độ dốc nằm ngoài miền đo của Minetti thì đa thức bậc 5 phân kỳ rất nhanh. */
export const MIN_GRADE = -0.45;
export const MAX_GRADE = 0.45;

/**
 * Chi phí năng lượng chạy bộ, J/kg/m, theo độ dốc i (dạng thập phân: 0.05 = 5%).
 * Đa thức khớp dữ liệu đo của Minetti và cộng sự trên máy chạy, độ dốc −45%
 * đến +45%.
 */
export function minettiCost(i: number): number {
  const clamped = Math.max(MIN_GRADE, Math.min(MAX_GRADE, i));
  return (
    280.5 * clamped ** 5 -
    58.7 * clamped ** 4 -
    76.8 * clamped ** 3 +
    51.9 * clamped ** 2 +
    19.6 * clamped +
    2.5
  );
}

/**
 * Giới hạn tăng tốc khi xuống dốc.
 *
 * Phép nghịch đảo chi phí năng lượng chỉ đúng ở độ dốc vừa phải. Quanh −15%
 * đường cong Minetti chạm cực tiểu ở 0,94 J/kg/m, tức chưa tới 40% chi phí
 * chạy bằng — nghịch đảo thẳng sẽ cho tốc độ gấp 2,7 lần, nghĩa là người chạy
 * 5:00/km đổ đèo ở 1:52/km. Thực tế xuống dốc bị chặn bởi phanh chân, tần số
 * bước và độ an toàn chứ không phải bởi chuyển hoá năng lượng.
 */
const MAX_DOWNHILL_SPEEDUP = 1.25;

/** Lên dốc gắt thì người ta chuyển sang đi bộ nhanh chứ không dừng hẳn. */
const MAX_UPHILL_SLOWDOWN = 0.25;

/**
 * Tốc độ chạy ở độ dốc `grade`, giữ nỗ lực không đổi.
 *
 * Giữ nỗ lực không đổi thì tốc độ tỉ lệ nghịch với chi phí năng lượng mỗi mét,
 * trong khoảng mà giả định đó còn đúng.
 */
export function runSpeedAtGrade(
  flatSpeed: number,
  grade: number,
  downhillCap = MAX_DOWNHILL_SPEEDUP,
): number {
  const flatCost = minettiCost(0);
  const cost = minettiCost(grade);
  // Chi phí luôn dương trong miền đã kẹp, nhưng chặn dưới cho chắc.
  const ratio = flatCost / Math.max(cost, 0.1);
  const bounded = Math.max(MAX_UPHILL_SLOWDOWN, Math.min(downhillCap, ratio));
  return flatSpeed * bounded;
}

export interface RunPaceParams {
  /** Tốc độ trên đường bằng, m/s. */
  flatSpeed: number;
  /** Hệ số mệt mỏi: dương là chậm dần, âm là negative split. */
  fatigueFactor: number;
  /** Quãng đường khởi động, mét. */
  warmupDistance: number;
  /** Mức chậm hơn lúc mới xuất phát, dạng thập phân (0.08 = chậm hơn 8%). */
  warmupPenalty: number;
}

export const DEFAULT_RUN_PARAMS: Omit<RunPaceParams, 'flatSpeed'> = {
  fatigueFactor: 0.03,
  warmupDistance: 400,
  warmupPenalty: 0.08,
};

/**
 * Hệ số điều chỉnh tốc độ theo tiến độ buổi tập.
 *
 * Gộp hai hiệu ứng: khởi động (200–500m đầu chậm hơn, gần như mọi buổi chạy
 * thật đều có) và mệt mỏi (chậm dần tuyến tính về cuối).
 */
export function progressFactor(
  distance: number,
  totalDistance: number,
  params: Pick<RunPaceParams, 'fatigueFactor' | 'warmupDistance' | 'warmupPenalty'>,
): number {
  const { fatigueFactor, warmupDistance, warmupPenalty } = params;

  let factor = 1;

  if (warmupDistance > 0 && distance < warmupDistance) {
    const ramp = distance / warmupDistance;
    factor *= 1 - warmupPenalty * (1 - ramp);
  }

  if (totalDistance > 0) {
    const progress = Math.min(1, distance / totalDistance);
    factor /= 1 + fatigueFactor * progress;
  }

  return factor;
}
