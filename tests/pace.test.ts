import { describe, it, expect } from 'vitest';
import {
  minettiCost,
  runSpeedAtGrade,
  progressFactor,
  MIN_GRADE,
  MAX_GRADE,
} from '../src/core/models/pace-run';
import {
  bikeSpeedAtGrade,
  powerRequired,
  powerForFlatSpeed,
  DEFAULT_BIKE_PARAMS,
} from '../src/core/models/pace-bike';

describe('minettiCost', () => {
  it('ở độ dốc 0 cho chi phí net khoảng 2,5 J/kg/m', () => {
    expect(minettiCost(0)).toBeCloseTo(2.5, 6);
  });

  it('lên dốc 10% tốn gần gấp đôi chạy bằng', () => {
    const ratio = minettiCost(0.1) / minettiCost(0);
    expect(ratio).toBeGreaterThan(1.7);
    expect(ratio).toBeLessThan(2.3);
  });

  it('kẹp độ dốc ngoài miền đo', () => {
    expect(minettiCost(0.9)).toBe(minettiCost(MAX_GRADE));
    expect(minettiCost(-0.9)).toBe(minettiCost(MIN_GRADE));
    expect(minettiCost(100)).toBe(minettiCost(MAX_GRADE));
  });

  it('luôn dương trong toàn miền đo', () => {
    for (let g = MIN_GRADE; g <= MAX_GRADE; g += 0.01) {
      expect(minettiCost(g)).toBeGreaterThan(0);
    }
  });

  it('có cực tiểu quanh −10%, không phải ở độ dốc 0', () => {
    // Đây là đặc trưng của đường cong Minetti mà mô hình tuyến tính không có.
    const costAtMinus10 = minettiCost(-0.1);
    expect(costAtMinus10).toBeLessThan(minettiCost(0));
    expect(costAtMinus10).toBeLessThan(minettiCost(-0.25));
  });
});

describe('runSpeedAtGrade', () => {
  const flat = 3.33; // 5:00/km

  it('lên dốc 5% chậm hơn chạy bằng', () => {
    expect(runSpeedAtGrade(flat, 0.05)).toBeLessThan(flat);
  });

  it('xuống dốc nhẹ 2–3% nhanh hơn chạy bằng', () => {
    expect(runSpeedAtGrade(flat, -0.02)).toBeGreaterThan(flat);
    expect(runSpeedAtGrade(flat, -0.03)).toBeGreaterThan(flat);
  });

  it('xuống dốc rất gắt chậm hơn chạy bằng — phải phanh', () => {
    // Bắt lỗi dùng mô hình tuyến tính thay vì Minetti: mô hình tuyến tính sẽ
    // cho tốc độ tăng mãi khi dốc càng âm. Đường cong Minetti có cực tiểu chi
    // phí quanh −15%, dốc hơn nữa thì chi phí tăng trở lại.
    expect(runSpeedAtGrade(flat, -0.35)).toBeLessThan(flat);
    expect(runSpeedAtGrade(flat, -0.45)).toBeLessThan(flat);
  });

  it('tốc độ xuống dốc bị chặn trên — không ai đổ đèo ở 1:52/km', () => {
    // Nghịch đảo chi phí năng lượng thẳng tay sẽ cho tốc độ gấp 2,7 lần ở
    // −15%; thực tế xuống dốc bị chặn bởi phanh chân và tần số bước.
    for (let g = -0.45; g <= 0; g += 0.01) {
      expect(runSpeedAtGrade(flat, g)).toBeLessThanOrEqual(flat * 1.25 + 1e-9);
    }
  });

  it('tốc độ lên dốc không về 0 — chuyển sang đi bộ nhanh', () => {
    expect(runSpeedAtGrade(flat, 0.45)).toBeGreaterThan(flat * 0.2);
  });

  it('tốc độ giảm đơn điệu khi lên dốc gắt dần', () => {
    let prev = runSpeedAtGrade(flat, 0);
    for (let g = 0.02; g <= 0.4; g += 0.02) {
      const v = runSpeedAtGrade(flat, g);
      expect(v).toBeLessThanOrEqual(prev);
      prev = v;
    }
  });

  it('độ dốc 0 trả đúng tốc độ đường bằng', () => {
    expect(runSpeedAtGrade(flat, 0)).toBeCloseTo(flat, 9);
  });
});

describe('progressFactor', () => {
  const params = { fatigueFactor: 0.03, warmupDistance: 400, warmupPenalty: 0.08 };

  it('khởi động làm chậm lúc xuất phát', () => {
    expect(progressFactor(0, 10_000, params)).toBeCloseTo(1 - 0.08, 2);
  });

  it('hết khởi động thì hệ số về gần 1', () => {
    const atWarmupEnd = progressFactor(400, 10_000, params);
    expect(atWarmupEnd).toBeGreaterThan(0.95);
  });

  it('mệt mỏi làm chậm dần về cuối', () => {
    const early = progressFactor(5_000, 10_000, params);
    const late = progressFactor(10_000, 10_000, params);
    expect(late).toBeLessThan(early);
  });

  it('hệ số âm cho negative split — nửa sau nhanh hơn', () => {
    const neg = { ...params, fatigueFactor: -0.04 };
    const early = progressFactor(5_000, 10_000, neg);
    const late = progressFactor(10_000, 10_000, neg);
    expect(late).toBeGreaterThan(early);
  });

  it('không sinh giá trị phi lý khi quãng đường bằng 0', () => {
    expect(Number.isFinite(progressFactor(0, 0, params))).toBe(true);
  });
});

describe('mô hình đạp xe', () => {
  const p = DEFAULT_BIKE_PARAMS;

  it('công suất tăng theo tốc độ trên đường bằng', () => {
    expect(powerRequired(8, 0, p)).toBeLessThan(powerRequired(10, 0, p));
  });

  it('lực cản không khí chiếm ưu thế ở tốc độ cao', () => {
    // Gấp đôi tốc độ làm công suất tăng hơn gấp đôi (bậc ba theo v).
    const ratio = powerRequired(12, 0, p) / powerRequired(6, 0, p);
    expect(ratio).toBeGreaterThan(4);
  });

  it('ở công suất không đổi, tốc độ giảm khi độ dốc tăng', () => {
    const power = 200;
    let prev = bikeSpeedAtGrade(power, -0.02, p);
    for (const grade of [0, 0.02, 0.05, 0.08, 0.12]) {
      const v = bikeSpeedAtGrade(power, grade, p);
      expect(v).toBeLessThan(prev);
      prev = v;
    }
  });

  it('xuống dốc bị kẹp ở tốc độ an toàn tối đa', () => {
    const v = bikeSpeedAtGrade(200, -0.25, p);
    expect(v).toBeLessThanOrEqual(p.maxDescentSpeed);
  });

  it('lên dốc gắt không xuống dưới tốc độ dắt bộ', () => {
    const v = bikeSpeedAtGrade(100, 0.35, p);
    expect(v).toBeGreaterThanOrEqual(p.minClimbSpeed);
  });

  it('giải ngược khớp với phương trình thuận', () => {
    for (const grade of [-0.05, 0, 0.03, 0.08]) {
      for (const power of [120, 200, 300]) {
        const v = bikeSpeedAtGrade(power, grade, p);
        // Chỉ kiểm tra khi không bị kẹp ở hai biên.
        if (v > p.minClimbSpeed * 1.01 && v < p.maxDescentSpeed * 0.99) {
          expect(Math.abs(powerRequired(v, grade, p) - power)).toBeLessThan(1);
        }
      }
    }
  });

  it('powerForFlatSpeed quy đổi đúng chiều ngược lại', () => {
    const target = 8.33; // 30 km/h
    const power = powerForFlatSpeed(target, p);
    expect(bikeSpeedAtGrade(power, 0, p)).toBeCloseTo(target, 2);
  });

  it('luôn trả giá trị hữu hạn ở mọi độ dốc', () => {
    for (let g = -0.4; g <= 0.4; g += 0.05) {
      const v = bikeSpeedAtGrade(200, g, p);
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThan(0);
    }
  });
});
