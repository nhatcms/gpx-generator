/**
 * Hệ số Savitzky–Golay cho đa thức bậc 2, cửa sổ `window` điểm.
 *
 * Tính bằng nghiệm bình phương tối thiểu của ma trận Vandermonde. Chỉ cần hàng
 * giữa của (AᵀA)⁻¹Aᵀ vì ta chỉ lấy giá trị làm mượt tại tâm cửa sổ.
 */
function savitzkyGolayCoefficients(window: number): number[] {
  const half = (window - 1) / 2;

  // Với đa thức bậc 2, các moment lẻ triệt tiêu nên hệ phương trình rút gọn
  // còn hai ẩn và giải được dạng đóng.
  let m0 = 0;
  let m2 = 0;
  let m4 = 0;
  for (let z = -half; z <= half; z += 1) {
    m0 += 1;
    m2 += z * z;
    m4 += z * z * z * z;
  }

  const denom = m0 * m4 - m2 * m2;
  const coefficients: number[] = [];
  for (let z = -half; z <= half; z += 1) {
    coefficients.push((m4 - m2 * z * z) / denom);
  }
  return coefficients;
}

/**
 * Làm mượt chuỗi độ cao bằng bộ lọc Savitzky–Golay.
 *
 * Dữ liệu DEM 30m có nhiễu bậc thang do lượng tử hoá độ phân giải: biên độ nhỏ
 * nhưng tần số cao và rải đều toàn tuyến. Ghi thẳng vào GPX sẽ khiến Strava
 * cộng dồn các bậc thành elevation gain phóng đại — một tuyến bằng phẳng có
 * thể ra hàng trăm mét leo dốc.
 *
 * Dùng Savitzky–Golay thay vì trung bình trượt vì nó giữ được biên độ của đỉnh
 * và đáy thật trong khi vẫn khử nhiễu tần số cao; trung bình trượt làm bẹt các
 * đỉnh đồi thật.
 */
export function smoothElevation(
  elevations: readonly number[],
  window = 15,
): number[] {
  const n = elevations.length;
  if (n === 0) return [];

  // Cửa sổ phải lẻ và không dài hơn chuỗi — tuyến rất ngắn phải xử lý được.
  let w = Math.min(window, n);
  if (w % 2 === 0) w -= 1;
  if (w < 5) return [...elevations];

  const coefficients = savitzkyGolayCoefficients(w);
  const half = (w - 1) / 2;
  const out: number[] = new Array(n);

  for (let i = 0; i < n; i += 1) {
    let sum = 0;
    for (let k = -half; k <= half; k += 1) {
      // Biên: phản xạ chỉ số thay vì cắt cụt, để hai đầu không bị kéo về 0.
      let j = i + k;
      if (j < 0) j = -j;
      if (j >= n) j = 2 * (n - 1) - j;
      j = Math.max(0, Math.min(n - 1, j));
      sum += coefficients[k + half]! * elevations[j]!;
    }
    out[i] = sum;
  }
  return out;
}

/**
 * Elevation gain theo cách Strava tính: chỉ cộng các chênh lệch dương vượt
 * ngưỡng tối thiểu, để loại phần nhiễu còn sót sau khi làm mượt.
 */
export function calculateGain(
  elevations: readonly number[],
  threshold = 3,
): number {
  let gain = 0;
  let reference = elevations[0];
  if (reference === undefined) return 0;

  for (let i = 1; i < elevations.length; i += 1) {
    const current = elevations[i]!;
    const delta = current - reference;

    if (delta >= threshold) {
      gain += delta;
      reference = current;
    } else if (delta < 0) {
      // Xuống dốc: hạ mốc tham chiếu để lần lên kế tiếp đo từ đáy.
      reference = current;
    }
  }
  return gain;
}

/**
 * Độ dốc tại mỗi điểm, dạng thập phân (0.05 = 5%).
 *
 * Phải tính trên elevation **đã làm mượt**: dùng dữ liệu thô sẽ cho ra độ dốc
 * giả hàng chục phần trăm giữa hai điểm cách nhau vài mét, và mô hình pace
 * Minetti sẽ khuếch đại sai số đó.
 */
export function calculateGrades(
  elevations: readonly number[],
  distances: readonly number[],
  baselineMeters = 0,
): number[] {
  const n = elevations.length;
  const out: number[] = new Array(n).fill(0);

  // Với baseline, sai phân lấy giữa hai điểm cách nhau khoảng `baselineMeters`
  // thay vì hai điểm kề nhau: trên tuyến chia đều 2m, sai phân điểm kề khuếch
  // đại phần nhiễu còn sót sau làm mượt thành độ dốc giật cục.
  const half = baselineMeters / 2;
  let lo = 0;
  let hi = 0;

  for (let i = 0; i < n; i += 1) {
    if (half > 0) {
      while (lo < i && distances[i]! - distances[lo]! > half) lo += 1;
      if (hi < i) hi = i;
      while (hi < n - 1 && distances[hi + 1]! - distances[i]! <= half) hi += 1;
    } else {
      // Sai phân trung tâm, lùi về sai phân một phía ở hai đầu.
      lo = Math.max(0, i - 1);
      hi = Math.min(n - 1, i + 1);
    }
    const a = half > 0 && lo === hi ? Math.max(0, i - 1) : lo;
    const b = half > 0 && lo === hi ? Math.min(n - 1, i + 1) : hi;
    const run = distances[b]! - distances[a]!;
    if (run > 0.5) {
      out[i] = (elevations[b]! - elevations[a]!) / run;
    }
  }
  return out;
}
