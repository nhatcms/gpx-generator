import { describe, it, expect } from 'vitest';
import {
  runSurfaceFactor,
  bikeCrrFactor,
  RUN_SURFACE_SPEED,
  BIKE_SURFACE_CRR,
} from '../src/core/models/surface';
import { generateActivity } from '../src/core/generate';
import type { ActivityParams, RoutePoint } from '../src/core/types';
import { getDevice, DEFAULT_DEVICE_KEY } from '../src/core/gpx/devices';
import { haversine } from '../src/core/geo';

describe('hệ số ma sát theo mặt đường', () => {
  it('mặt đường thiếu hoặc lạ coi như nhựa — hệ số 1', () => {
    expect(runSurfaceFactor(undefined)).toBe(1);
    expect(runSurfaceFactor('mặt_trăng')).toBe(1);
    expect(bikeCrrFactor(undefined)).toBe(1);
    expect(bikeCrrFactor('mặt_trăng')).toBe(1);
  });

  it('nhựa là mốc chuẩn, mặt thô chậm hơn khi chạy và cản lăn lớn hơn khi đạp', () => {
    expect(runSurfaceFactor('asphalt')).toBe(1);
    expect(bikeCrrFactor('asphalt')).toBe(1);

    expect(runSurfaceFactor('gravel')).toBeLessThan(1);
    expect(runSurfaceFactor('sand')).toBeLessThan(runSurfaceFactor('gravel'));

    expect(bikeCrrFactor('gravel')).toBeGreaterThan(1);
    expect(bikeCrrFactor('sand')).toBeGreaterThan(bikeCrrFactor('gravel'));
  });

  it('mọi hệ số đều dương và trong miền hợp lý', () => {
    for (const [surface, factor] of Object.entries(RUN_SURFACE_SPEED)) {
      expect(factor, surface).toBeGreaterThan(0.5);
      expect(factor, surface).toBeLessThanOrEqual(1);
    }
    for (const [surface, factor] of Object.entries(BIKE_SURFACE_CRR)) {
      expect(factor, surface).toBeGreaterThanOrEqual(1);
      expect(factor, surface).toBeLessThanOrEqual(8);
    }
  });
});

/** Tuyến thẳng bắc–nam dài ~4km, mỗi điểm cách nhau ~50m. */
function straightRoute(surfaceFor: (fraction: number) => string | undefined): RoutePoint[] {
  const points: RoutePoint[] = [];
  const count = 81;
  for (let i = 0; i < count; i += 1) {
    // 0,00045 độ vĩ ≈ 50m.
    const lat = 10.77 + i * 0.00045;
    const point: RoutePoint = { lat, lon: 106.7, distance: 0, elevation: 5 };
    const surface = surfaceFor(i / (count - 1));
    if (surface) point.surface = surface;
    points.push(point);
  }
  let acc = 0;
  for (let i = 1; i < count; i += 1) {
    acc += haversine(points[i - 1]!, points[i]!);
    points[i]!.distance = acc;
  }
  return points;
}

function params(targetDistance: number): ActivityParams {
  return {
    mode: 'run',
    name: 'Test surface',
    startTime: new Date('2026-01-05T06:30:00+07:00'),
    targetDistance,
    targetDuration: Math.round((targetDistance / 1000) * 5 * 60),
    durationBasis: 'moving',
    noisePreset: 'openSky',
    deviceKey: DEFAULT_DEVICE_KEY,
    // Tắt mệt mỏi và dừng đèn đỏ để cô lập hiệu ứng mặt đường.
    fatigueFactor: 0,
    simulateStops: false,
    seed: 42,
  };
}

describe('generate — mặt đường ảnh hưởng pace', () => {
  it('nửa tuyến là cát thì nửa đó đi chậm hơn rõ rệt nửa đường nhựa', () => {
    const route = straightRoute((f) => (f < 0.5 ? 'asphalt' : 'sand'));
    const total = route[route.length - 1]!.distance;
    const device = getDevice(DEFAULT_DEVICE_KEY);

    const result = generateActivity(route, params(Math.round(total)), device);

    // Thời điểm vượt mốc giữa tuyến, đo trên chuỗi điểm cuối cùng.
    const points = result.activity.points;
    let traveled = 0;
    let midTime: number | null = null;
    for (let i = 1; i < points.length; i += 1) {
      traveled += haversine(points[i - 1]!, points[i]!);
      if (traveled >= result.summary.distance / 2) {
        midTime = points[i]!.time.getTime();
        break;
      }
    }
    expect(midTime).not.toBeNull();

    const start = points[0]!.time.getTime();
    const end = points[points.length - 1]!.time.getTime();
    const firstHalf = (midTime! - start) / 1000;
    const secondHalf = (end - midTime!) / 1000;

    // Cát có hệ số 0,8 nên nửa sau phải chậm hơn ~25%; đòi hỏi tối thiểu 10%
    // để không nhạy với nhiễu và dao động OU.
    expect(secondHalf).toBeGreaterThan(firstHalf * 1.1);
  });

  it('tuyến không có dữ liệu surface cho kết quả y hệt trước đây', () => {
    const route = straightRoute(() => undefined);
    const total = route[route.length - 1]!.distance;
    const device = getDevice(DEFAULT_DEVICE_KEY);

    const plain = generateActivity(route, params(Math.round(total)), device);
    const tagged = generateActivity(
      straightRoute(() => 'asphalt'),
      params(Math.round(total)),
      device,
    );

    // asphalt có hệ số 1 nên hai kết quả phải trùng từng điểm.
    expect(plain.summary.distance).toBe(tagged.summary.distance);
    expect(plain.summary.movingTime).toBe(tagged.summary.movingTime);
  });
});
