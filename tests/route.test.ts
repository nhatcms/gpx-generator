import { describe, it, expect } from 'vitest';
import { densifyRoute, indexAtDistance, valueAtDistance } from '../src/core/route';
import { distanceToPolyline, distanceToPolylineRange, cumulativeDistance, destination } from '../src/core/geo';
import { createRng } from '../src/core/models/random';
import { parseGpx } from '../src/core/gpx/parse';
import type { RoutePoint } from '../src/core/types';

const sparse: RoutePoint[] = [
  { lat: 10.77, lon: 106.7, distance: 0, elevation: 10, surface: 'asphalt', wayType: 'road' },
  { lat: 10.7709, lon: 106.7, distance: 100, elevation: 20, surface: 'gravel', wayType: 'street' },
  { lat: 10.7709, lon: 106.7003, distance: 133, elevation: 20 },
];

describe('densifyRoute', () => {
  it('không đoạn nào dài hơn bước chia, giữ nguyên mọi đỉnh gốc', () => {
    const dense = densifyRoute(sparse, 2);
    for (let i = 1; i < dense.length; i += 1) {
      expect(dense[i]!.distance - dense[i - 1]!.distance).toBeLessThanOrEqual(2 + 1e-9);
    }
    for (const p of sparse) {
      expect(dense).toContainEqual(p);
    }
    expect(dense[dense.length - 1]!.distance).toBe(133);
  });

  it('điểm chèn mang thuộc tính của đoạn chứa nó và độ cao nội suy', () => {
    const dense = densifyRoute(sparse, 2);
    const mid = dense.find((p) => p.distance === 50)!;
    expect(mid.surface).toBe('asphalt');
    expect(mid.wayType).toBe('road');
    expect(mid.elevation).toBeCloseTo(15, 6);
  });

  it('tuyến dưới 2 điểm trả nguyên', () => {
    expect(densifyRoute(sparse.slice(0, 1), 2)).toHaveLength(1);
  });
});

describe('indexAtDistance / valueAtDistance', () => {
  const distances = [0, 1, 5, 30, 31, 100];

  it('trả chỉ số lớn nhất có distance ≤ d, kẹp hai đầu', () => {
    expect(indexAtDistance(distances, -5)).toBe(0);
    expect(indexAtDistance(distances, 0)).toBe(0);
    expect(indexAtDistance(distances, 4.9)).toBe(1);
    expect(indexAtDistance(distances, 30)).toBe(3);
    expect(indexAtDistance(distances, 99)).toBe(4);
    expect(indexAtDistance(distances, 500)).toBe(5);
  });

  it('nội suy tuyến tính giữa hai điểm kẹp', () => {
    expect(valueAtDistance([0, 10], [0, 100], 2.5)).toBeCloseTo(25, 9);
  });
});

describe('distanceToPolylineRange', () => {
  it('trùng với quét cả tuyến khi cửa sổ phủ đoạn gần nhất', () => {
    const line = [];
    let cur = { lat: 10.77, lon: 106.7 };
    for (let i = 0; i < 400; i += 1) {
      line.push(cur);
      cur = destination(cur, Math.sin(i / 30) * 0.9, 5);
    }
    const cumulative = cumulativeDistance(line);
    const rng = createRng(3);
    for (let k = 0; k < 50; k += 1) {
      const i = Math.floor(rng.next() * line.length);
      const p = destination(line[i]!, rng.next() * 2 * Math.PI, rng.next() * 20);
      const full = distanceToPolyline(p, line);
      const ranged = distanceToPolylineRange(p, line, cumulative, cumulative[i]! - 70, cumulative[i]! + 70);
      expect(ranged).toBeCloseTo(full, 6);
    }
  });
});

describe('random — hạt giống', () => {
  it('số nguyên giữ nguyên chuỗi cũ, số thập phân không đụng số nguyên', () => {
    expect(createRng(12345).next()).toBe(createRng(12345).next());
    expect(createRng(-5).next()).toBe(createRng(-5 >>> 0).next());
    expect(createRng(1.7).next()).not.toBe(createRng(1).next());
  });
});

describe('parseGpx — múi giờ', () => {
  it('thời gian không có hậu tố múi giờ được hiểu là UTC', () => {
    const xml =
      '<gpx><trk><trkseg>' +
      '<trkpt lat="10.77" lon="106.7"><time>2026-10-11T06:30:00</time></trkpt>' +
      '<trkpt lat="10.771" lon="106.7"><time>2026-10-11T06:30:01Z</time></trkpt>' +
      '</trkseg></trk></gpx>';
    const parsed = parseGpx(xml);
    expect(parsed.points[0]!.time!.toISOString()).toBe('2026-10-11T06:30:00.000Z');
    expect(parsed.points[1]!.time!.toISOString()).toBe('2026-10-11T06:30:01.000Z');
  });
});
