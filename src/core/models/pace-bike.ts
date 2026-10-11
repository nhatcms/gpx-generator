export interface BikeParams {
  /** Khối lượng người + xe, kg. */
  totalMass: number;
  /** Hệ số cản lăn. 0,005 cho lốp đường nhựa. */
  crr: number;
  /** Diện tích cản hiệu dụng, m². 0,32 cho tư thế ngồi thẳng. */
  cda: number;
  /** Khối lượng riêng không khí, kg/m³. */
  airDensity: number;
  /** Hiệu suất truyền động. */
  drivetrainEfficiency: number;
  /** Tốc độ an toàn tối đa khi thả trôi xuống dốc, m/s. */
  maxDescentSpeed: number;
  /** Tốc độ tối thiểu khi lên dốc gắt, m/s. Chậm hơn thì người ta xuống dắt bộ. */
  minClimbSpeed: number;
}

export const DEFAULT_BIKE_PARAMS: BikeParams = {
  totalMass: 80,
  crr: 0.005,
  cda: 0.32,
  airDensity: 1.225,
  drivetrainEfficiency: 0.97,
  maxDescentSpeed: 65 / 3.6,
  minClimbSpeed: 6 / 3.6,
};

const G = 9.80665;

/**
 * Công suất cần thiết để giữ tốc độ `v` ở độ dốc `grade`, watt.
 *
 * P = (F_lăn + F_dốc + F_khí) × v / hiệu_suất
 */
export function powerRequired(v: number, grade: number, p: BikeParams): number {
  const theta = Math.atan(grade);
  const rolling = p.crr * p.totalMass * G * Math.cos(theta);
  const gravity = p.totalMass * G * Math.sin(theta);
  const drag = 0.5 * p.airDensity * p.cda * v * v;
  return ((rolling + gravity + drag) * v) / p.drivetrainEfficiency;
}

/**
 * Giải ngược: tốc độ đạt được ở công suất và độ dốc cho trước.
 *
 * Phương trình bậc ba theo v, giải bằng Newton–Raphson với giá trị khởi tạo là
 * tốc độ trước đó. Lùi về tìm kiếm nhị phân nếu Newton không hội tụ — đạo hàm
 * gần 0 ở vùng tốc độ rất thấp có thể làm nó nhảy ra ngoài miền.
 */
export function bikeSpeedAtGrade(
  power: number,
  grade: number,
  p: BikeParams,
  initialGuess = 7,
): number {
  const clamp = (v: number): number =>
    Math.max(p.minClimbSpeed, Math.min(p.maxDescentSpeed, v));

  let v = Math.max(1, initialGuess);

  for (let iter = 0; iter < 20; iter += 1) {
    const f = powerRequired(v, grade, p) - power;
    if (Math.abs(f) < 0.01) return clamp(v);

    // Đạo hàm giải tích của P theo v.
    const theta = Math.atan(grade);
    const rolling = p.crr * p.totalMass * G * Math.cos(theta);
    const gravity = p.totalMass * G * Math.sin(theta);
    const df =
      (rolling + gravity + 1.5 * p.airDensity * p.cda * v * v) / p.drivetrainEfficiency;

    if (Math.abs(df) < 1e-9) break;
    const nextV = v - f / df;
    if (!Number.isFinite(nextV) || nextV <= 0) break;
    v = nextV;
  }

  // Tìm kiếm nhị phân trên miền tốc độ hợp lệ.
  let lo = 0.1;
  let hi = 100;
  for (let iter = 0; iter < 60; iter += 1) {
    const mid = (lo + hi) / 2;
    if (powerRequired(mid, grade, p) < power) lo = mid;
    else hi = mid;
  }
  return clamp((lo + hi) / 2);
}

/**
 * Công suất cần để đi tốc độ `targetSpeed` trên đường bằng.
 * Dùng để quy đổi "tốc độ trung bình người dùng nhập" thành công suất mô hình.
 */
export function powerForFlatSpeed(targetSpeed: number, p: BikeParams): number {
  return powerRequired(targetSpeed, 0, p);
}
