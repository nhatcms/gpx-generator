import { describe, it, expect } from 'vitest';
import { proposeAdjustment, lapsToCover } from '../src/state/auto-adjust';
import { createInitialParams } from '../src/state/store';
import { paceFromDistance } from '../src/state/format';
import type { ActivityParams } from '../src/core/types';

const params = (overrides: Partial<ActivityParams>): ActivityParams => ({
  ...createInitialParams(new Date(Date.UTC(2026, 9, 11, 0, 0))),
  ...overrides,
});

describe('proposeAdjustment', () => {
  it('tuyến ngắn hơn quãng đường nhập (tình huống 3,68 km / 5,04 km): theo tuyến, giữ nhịp độ', () => {
    const p = params({ mode: 'run', targetDistance: 5_040, targetDuration: 42 * 60 + 50 });
    const result = proposeAdjustment({ params: p, route: null, lapDistance: 3_680, closedLoop: false, laps: 1 })!;
    expect(result.patch.targetDistance).toBe(3_680);
    // Nhịp độ người dùng định chạy (8:30/km) giữ nguyên.
    const before = paceFromDistance(p.targetDistance, p.targetDuration);
    const after = paceFromDistance(result.patch.targetDistance!, result.patch.targetDuration!);
    expect(Math.abs(after - before)).toBeLessThan(1);
    expect(result.laps).toBeUndefined();
    expect(result.changes.join('\n')).toMatch(/5,04 km → 3,68 km/);
  });

  it('tuyến vòng: thêm vòng cho đủ quãng đường, không đổi con số người dùng nhập', () => {
    const p = params({ targetDistance: 10_000, targetDuration: 3600 });
    const result = proposeAdjustment({ params: p, route: null, lapDistance: 2_760, closedLoop: true, laps: 1 })!;
    expect(result.laps).toBe(4);
    expect(result.patch).toEqual({});
    expect(result.changes[0]).toMatch(/Số vòng 1 → 4/);
  });

  it('tuyến vòng đã đủ hoặc thừa vòng: không đề xuất gì', () => {
    const p = params({ targetDistance: 10_000, targetDuration: 3600 });
    expect(proposeAdjustment({ params: p, route: null, lapDistance: 2_760, closedLoop: true, laps: 4 })).toBeNull();
    expect(proposeAdjustment({ params: p, route: null, lapDistance: 2_760, closedLoop: true, laps: 9 })).toBeNull();
  });

  it('tuyến dài hơn quãng đường (không vòng): không đổi — chuỗi sinh tự cắt', () => {
    const p = params({ targetDistance: 5_000, targetDuration: 1800 });
    expect(proposeAdjustment({ params: p, route: null, lapDistance: 6_500, closedLoop: false, laps: 1 })).toBeNull();
  });

  it('nhịp độ vô lý với môn: thay bằng thời gian của người tập bình thường', () => {
    // 10km trong 20 phút — 2:00/km, nhanh hơn kỷ lục thế giới.
    const p = params({ mode: 'run', targetDistance: 10_000, targetDuration: 1200 });
    const result = proposeAdjustment({ params: p, route: null, lapDistance: 10_000, closedLoop: false, laps: 1 })!;
    expect(result.patch.targetDuration).toBeGreaterThan(55 * 60);
    expect(result.changes.join()).toMatch(/không hợp lý/);
  });

  it('nhịp tim tối đa không lớn hơn trung bình: nâng tối đa', () => {
    const p = params({ targetDistance: 5_000, targetDuration: 1800, biometrics: { averageHeartRate: 160, maxHeartRate: 150 } });
    const result = proposeAdjustment({ params: p, route: null, lapDistance: 5_000, closedLoop: false, laps: 1 })!;
    expect(result.patch.biometrics?.maxHeartRate).toBeGreaterThan(160);
  });

  it('mọi thứ đã hợp lý thì trả null; chưa có tuyến thì không đề xuất', () => {
    const p = params({ targetDistance: 5_000, targetDuration: 1800 });
    expect(proposeAdjustment({ params: p, route: null, lapDistance: 5_000, closedLoop: false, laps: 1 })).toBeNull();
    expect(proposeAdjustment({ params: p, route: null, lapDistance: 0, closedLoop: false, laps: 1 })).toBeNull();
  });
});

describe('lapsToCover', () => {
  it('làm tròn lên, thiếu dưới 3% vẫn tính là đủ', () => {
    expect(lapsToCover(10_000, 2_760)).toBe(4);
    expect(lapsToCover(10_000, 3_400)).toBe(3);
    expect(lapsToCover(10_000, 5_000)).toBe(2);
    expect(lapsToCover(10_000, 3_300)).toBe(3);
  });
});
