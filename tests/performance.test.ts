import { describe, it, expect } from 'vitest';
import { generateActivity } from '../src/core/generate';
import { DEVICES } from '../src/core/gpx/devices';
import { destination } from '../src/core/geo';
import type { ActivityParams, RoutePoint } from '../src/core/types';

/**
 * Ngân sách thời gian sinh cho tuyến dài.
 *
 * Trước khi sửa, bước kẹp nhiễu quét cả tuyến cho mỗi trackpoint: marathon mất
 * gần 40 giây và treo giao diện. Ngân sách đặt rộng (máy CI chậm hơn máy dev
 * vài lần) nhưng vẫn chặn được việc quay lại độ phức tạp O(n·m).
 */
function longRoute(length: number, spacing: number, wayTypes: boolean): RoutePoint[] {
  const out: RoutePoint[] = [];
  let cur = { lat: 10.77, lon: 106.7 };
  const n = Math.floor(length / spacing);
  for (let i = 0; i < n; i += 1) {
    const progress = i / n;
    out.push({
      lat: cur.lat,
      lon: cur.lon,
      distance: i * spacing,
      elevation: 10 + 40 * Math.exp(-(((progress - 0.5) * 4) ** 2)),
      ...(wayTypes ? { wayType: ['road', 'street', 'state_road'][Math.floor(i / 200) % 3]! } : {}),
    });
    cur = destination(cur, Math.sin(progress * 6 * Math.PI) * 0.8, spacing);
  }
  return out;
}

const params = (overrides: Partial<ActivityParams>): ActivityParams => ({
  mode: 'run',
  name: 'x',
  startTime: new Date(Date.UTC(2026, 9, 11, 6, 30)),
  targetDistance: 10_000,
  targetDuration: 3000,
  durationBasis: 'moving',
  noisePreset: 'suburban',
  deviceKey: 'garminForerunner',
  fatigueFactor: 0.03,
  simulateStops: true,
  seed: 12345,
  ...overrides,
});

describe('hiệu năng sinh hoạt động (tiêu chí #2)', () => {
  it('marathon 42km sinh trong vài giây', () => {
    const route = longRoute(42_195, 5, false);
    const t0 = performance.now();
    const { summary } = generateActivity(
      route,
      params({ targetDistance: 42_000, targetDuration: 4 * 3600 }),
      DEVICES.garminForerunner!,
    );
    const elapsed = performance.now() - t0;
    expect(Math.abs(summary.distanceError)).toBeLessThan(0.01);
    expect(elapsed).toBeLessThan(6000);
  });

  it('100km đạp xe với nhiễu tự động sinh trong vài giây', () => {
    const route = longRoute(100_000, 10, true);
    const t0 = performance.now();
    generateActivity(
      route,
      params({ mode: 'bike', noisePreset: 'auto', targetDistance: 99_000, targetDuration: 4 * 3600 }),
      DEVICES.garminForerunner!,
    );
    expect(performance.now() - t0).toBeLessThan(8000);
  });
});
