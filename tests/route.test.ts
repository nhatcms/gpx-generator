import { describe, it, expect } from 'vitest';
import { densifyRoute, indexAtDistance, routeCoverage, snapWaypointsToPath, valueAtDistance } from '../src/core/route';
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

// Vòng vuông 400m, mỗi cạnh 100m (khoảng cách lấy theo trường `distance`).
const squareLoop: RoutePoint[] = [
  { lat: 10.77, lon: 106.7, distance: 0 },
  { lat: 10.771, lon: 106.7, distance: 100 },
  { lat: 10.771, lon: 106.701, distance: 200 },
  { lat: 10.77, lon: 106.701, distance: 300 },
  { lat: 10.77, lon: 106.7, distance: 400 },
];

describe('routeCoverage', () => {
  it('ngắn hơn một vòng: phần chạy qua dừng ở điểm về đích, phần còn lại tách riêng', () => {
    const c = routeCoverage(squareLoop, 150, 1)!;
    expect(c.finishLap).toBe(1);
    expect(c.finishDistance).toBe(150);
    expect(c.finish.lat).toBeCloseTo(10.771, 9);
    expect(c.finish.lon).toBeCloseTo(106.7005, 9);
    expect(c.covered.map((p) => p.distance)).toEqual([0, 100, 150]);
    expect(c.uncovered.map((p) => p.distance)).toEqual([150, 200, 300, 400]);
  });

  it('nhiều vòng: cả vòng có chạy qua, về đích giữa vòng cuối', () => {
    const c = routeCoverage(squareLoop, 900, 3)!;
    expect(c.finishLap).toBe(3);
    expect(c.covered).toHaveLength(squareLoop.length);
    expect(c.uncovered).toEqual([]);
    expect(c.finish.lat).toBeCloseTo(10.771, 9);
    expect(c.finish.lon).toBeCloseTo(106.7, 9);
  });

  it('về đích đúng cuối vòng thì tính là vòng đó', () => {
    const c = routeCoverage(squareLoop, 800, 2)!;
    expect(c.finishLap).toBe(2);
    expect(c.finish.lat).toBeCloseTo(10.77, 9);
    expect(c.finish.lon).toBeCloseTo(106.7, 9);
  });

  it('thiếu vòng hoặc tuyến hở ngắn hơn số km: về đích ở cuối tuyến có được', () => {
    expect(routeCoverage(squareLoop, 1000, 2)!.finishDistance).toBe(800);
    const open = squareLoop.slice(0, 3);
    const c = routeCoverage(open, 500, 4)!;
    expect(c.finishLap).toBe(1);
    expect(c.finishDistance).toBe(200);
    expect(c.uncovered).toEqual([]);
  });
});

describe('snapWaypointsToPath', () => {
  // Đường ven bờ chạy thẳng hướng đông 1 km; hồ ở phía bắc.
  const shore = [0, 250, 500, 750, 1000].map((m) => destination({ lat: 21.05, lon: 105.82 }, Math.PI / 2, m));

  it('điểm rơi xuống hồ được dời về đúng chỗ tuyến đi qua', () => {
    const inLake = destination(shore[2]!, 0, 120);
    const snapped = snapWaypointsToPath(shore, [shore[0]!, inLake, shore[4]!]);
    expect(distanceToPolyline(snapped[1]!, shore)).toBeLessThan(0.5);
    expect(snapped[1]!.lon).toBeCloseTo(shore[2]!.lon, 6);
    // Điểm đã nằm trên tuyến giữ nguyên toạ độ.
    expect(snapped[0]).toEqual(shore[0]);
    expect(snapped[2]).toEqual(shore[4]);
  });

  it('tuyến đi–về: điểm sau chiếu lên chiều về, không nhảy lùi về chiều đi', () => {
    const outAndBack = [...shore, ...shore.slice(0, -1).reverse()];
    const nearMid = destination(shore[2]!, 0, 30);
    const snapped = snapWaypointsToPath(outAndBack, [shore[0]!, shore[4]!, nearMid, shore[0]!]);
    expect(distanceToPolyline(snapped[2]!, shore)).toBeLessThan(0.5);
    expect(snapped[3]).toEqual(snapped[0]);
  });
});
