import { describe, it, expect } from 'vitest';
import {
  smoothElevation,
  calculateGain,
  calculateGrades,
} from '../src/core/models/elevation-smoothing';

/** Trung bình trượt, để so sánh với Savitzky–Golay. */
function movingAverage(series: readonly number[], window: number): number[] {
  const half = Math.floor(window / 2);
  return series.map((_, i) => {
    let sum = 0;
    let count = 0;
    for (let j = Math.max(0, i - half); j <= Math.min(series.length - 1, i + half); j += 1) {
      sum += series[j]!;
      count += 1;
    }
    return sum / count;
  });
}

describe('smoothElevation', () => {
  it('khử nhiễu bậc thang SRTM: địa hình phẳng không sinh gain giả', () => {
    // Địa hình thật phẳng ở 10m, DEM lượng tử hoá thành bậc 1m.
    const raw = Array.from({ length: 400 }, (_, i) => 10 + (Math.floor(i / 7) % 2));
    const smooth = smoothElevation(raw, 15);

    // Độ nhám tần số cao — độ lệch chuẩn của hiệu bậc hai — là đại lượng
    // thực sự sinh ra gain giả, và nó phải giảm mạnh sau khi làm mượt.
    const roughness = (series: readonly number[]): number => {
      const d2: number[] = [];
      for (let i = 2; i < series.length; i += 1) {
        d2.push(series[i]! - 2 * series[i - 1]! + series[i - 2]!);
      }
      const mean = d2.reduce((a, b) => a + b, 0) / d2.length;
      return Math.sqrt(d2.reduce((a, b) => a + (b - mean) ** 2, 0) / d2.length);
    };
    expect(roughness(smooth)).toBeLessThan(roughness(raw) * 0.25);

    // Ở ngưỡng Strava dùng, tuyến phẳng cho gain bằng 0 thay vì cộng dồn bậc.
    expect(calculateGain(smooth, 3)).toBe(0);
  });

  it('giữ biên độ đỉnh đồi thật tốt hơn trung bình trượt', () => {
    // Một đỉnh cao 20m rộng 40 điểm trên nền phẳng.
    const series = Array.from({ length: 200 }, (_, i) => {
      const d = i - 100;
      return Math.abs(d) < 20 ? 20 * Math.cos((d / 20) * (Math.PI / 2)) : 0;
    });

    const sg = smoothElevation(series, 15);
    const ma = movingAverage(series, 15);

    const peakSG = Math.max(...sg);
    const peakMA = Math.max(...ma);

    expect(peakSG).toBeGreaterThan(peakMA);
    // Savitzky–Golay giữ ít nhất 90% biên độ đỉnh thật.
    expect(peakSG).toBeGreaterThan(20 * 0.9);
  });

  it('giữ nguyên độ dốc của một con dốc thật 8% dài 500m', () => {
    // 1 điểm mỗi mét, dốc 8%.
    const raw = Array.from({ length: 500 }, (_, i) => i * 0.08);
    const smooth = smoothElevation(raw, 15);

    const measured = (smooth[400]! - smooth[100]!) / 300;
    expect(Math.abs(measured - 0.08) / 0.08).toBeLessThan(0.05);
  });

  it('cửa sổ dài hơn chuỗi không gây lỗi — tuyến rất ngắn vẫn chạy', () => {
    for (const n of [0, 1, 2, 3, 5, 9]) {
      const series = Array.from({ length: n }, (_, i) => i);
      const out = smoothElevation(series, 21);
      expect(out).toHaveLength(n);
      for (const v of out) expect(Number.isFinite(v)).toBe(true);
    }
  });

  it('không kéo hai đầu chuỗi về 0', () => {
    const series = Array.from({ length: 100 }, () => 50);
    const out = smoothElevation(series, 15);
    expect(out[0]!).toBeCloseTo(50, 6);
    expect(out[99]!).toBeCloseTo(50, 6);
  });
});

describe('calculateGain', () => {
  it('ngưỡng 3m bỏ qua dao động nhỏ hơn ngưỡng', () => {
    // Dao động ±1m quanh 10m: không phải leo dốc thật.
    const noisy = Array.from({ length: 200 }, (_, i) => 10 + (i % 2));
    expect(calculateGain(noisy, 3)).toBe(0);
    expect(calculateGain(noisy, 0)).toBeGreaterThan(50);
  });

  it('cộng đúng một con dốc thật', () => {
    const climb = Array.from({ length: 100 }, (_, i) => i * 0.5); // lên 49,5m
    // Ngưỡng trễ bỏ phần leo dở dang cuối cùng dưới 3m, đúng như Strava làm.
    const gain = calculateGain(climb, 3);
    expect(gain).toBeGreaterThan(49.5 - 3);
    expect(gain).toBeLessThanOrEqual(49.5);
  });

  it('không cộng đoạn xuống dốc', () => {
    const descent = Array.from({ length: 100 }, (_, i) => 50 - i * 0.5);
    expect(calculateGain(descent, 3)).toBe(0);
  });

  it('chuỗi rỗng cho 0', () => {
    expect(calculateGain([], 3)).toBe(0);
  });
});

describe('calculateGrades', () => {
  it('dốc đều cho độ dốc đúng', () => {
    const distances = Array.from({ length: 100 }, (_, i) => i * 10);
    const elevations = distances.map((d) => d * 0.05);
    const grades = calculateGrades(elevations, distances);
    for (let i = 1; i < grades.length - 1; i += 1) {
      expect(grades[i]!).toBeCloseTo(0.05, 6);
    }
  });

  it('địa hình phẳng cho độ dốc 0', () => {
    const distances = Array.from({ length: 50 }, (_, i) => i * 10);
    const grades = calculateGrades(distances.map(() => 20), distances);
    for (const g of grades) expect(g).toBe(0);
  });

  it('hai điểm trùng vị trí không chia cho 0', () => {
    const grades = calculateGrades([10, 20, 30], [0, 0, 0]);
    for (const g of grades) expect(Number.isFinite(g)).toBe(true);
  });
});
