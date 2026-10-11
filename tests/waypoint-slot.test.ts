import { describe, it, expect } from 'vitest';
import {
  projectOntoRoute,
  waypointAlongDistances,
  waypointInsertIndex,
  cutWaypointsAt,
} from '../src/state/waypoint-slot';
import type { GeoPoint, RoutePoint } from '../src/core/types';

/** ~111 m mỗi 0,001 độ vĩ ở gần xích đạo. */
const M_PER_DEG = 110_540;

/** Tuyến thẳng hướng bắc từ (10, 106), điểm cách đều `spacing` mét. */
function straightRoute(lengthM: number, spacing = 10): RoutePoint[] {
  const out: RoutePoint[] = [];
  for (let d = 0; d <= lengthM; d += spacing) {
    out.push({ lat: 10 + d / M_PER_DEG, lon: 106, distance: d });
  }
  return out;
}

const at = (d: number, lonOffset = 0): GeoPoint => ({ lat: 10 + d / M_PER_DEG, lon: 106 + lonOffset });

/**
 * Tuyến đi–về: bắc 1000 m rồi quay lại trên cùng con đường, lệch sang đông
 * ~3 m (đi hai bên đường).
 */
function outAndBack(): RoutePoint[] {
  const out = straightRoute(1000);
  const back = [...out].reverse().slice(1).map((p, i) => ({
    lat: p.lat,
    lon: 106 + 3 / 109_000,
    distance: 1000 + (i + 1) * 10,
  }));
  return [...out, ...back];
}

describe('projectOntoRoute', () => {
  it('cho vị trí dọc tuyến đúng tới vài mét', () => {
    const route = straightRoute(1000);
    const projection = projectOntoRoute(route, at(437, 0.0001));
    expect(projection!.along).toBeCloseTo(437, 0);
    // 0,0001 độ kinh ở vĩ độ 10 ≈ 11 m.
    expect(projection!.offset).toBeGreaterThan(10);
    expect(projection!.offset).toBeLessThan(12);
  });
});

describe('waypointInsertIndex', () => {
  it('chèn giữa đúng hai waypoint kẹp điểm click, không chỉ 1 hay 2', () => {
    const route = straightRoute(1000);
    const waypoints = [at(0), at(200), at(400), at(600), at(800), at(1000)];

    expect(waypointInsertIndex(route, waypoints, at(100))).toBe(1);
    expect(waypointInsertIndex(route, waypoints, at(300))).toBe(2);
    expect(waypointInsertIndex(route, waypoints, at(550))).toBe(3);
    expect(waypointInsertIndex(route, waypoints, at(750))).toBe(4);
    expect(waypointInsertIndex(route, waypoints, at(950))).toBe(5);
  });

  it('click lệch khỏi tuyến vẫn chiếu đúng vị trí dọc tuyến', () => {
    const route = straightRoute(1000);
    const waypoints = [at(0), at(500), at(1000)];
    expect(waypointInsertIndex(route, waypoints, at(700, 0.00005))).toBe(2);
  });

  it('không bao giờ chèn trước điểm đầu hay sau điểm cuối', () => {
    const route = straightRoute(1000);
    const waypoints = [at(0), at(500), at(1000)];
    expect(waypointInsertIndex(route, waypoints, at(0))).toBe(1);
    expect(waypointInsertIndex(route, waypoints, at(1000))).toBe(2);
  });

  it('tuyến vòng (điểm cuối trùng điểm đầu) vẫn xếp đúng thứ tự', () => {
    // Vòng vuông 4 cạnh 250 m.
    const pts: GeoPoint[] = [];
    const side = 250;
    const dLat = side / M_PER_DEG;
    const dLon = side / 109_000;
    const corners: GeoPoint[] = [
      { lat: 10, lon: 106 },
      { lat: 10 + dLat, lon: 106 },
      { lat: 10 + dLat, lon: 106 + dLon },
      { lat: 10, lon: 106 + dLon },
      { lat: 10, lon: 106 },
    ];
    const route: RoutePoint[] = [];
    let distance = 0;
    for (let c = 0; c < corners.length - 1; c += 1) {
      const a = corners[c]!;
      const b = corners[c + 1]!;
      for (let k = 0; k < 25; k += 1) {
        const t = k / 25;
        route.push({ lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t, distance });
        distance += 10;
      }
    }
    route.push({ ...corners[4]!, distance });
    pts.push(corners[0]!, corners[2]!, corners[0]!);

    const along = waypointAlongDistances(route, pts);
    expect(along[0]).toBeCloseTo(0, 0);
    expect(along[1]).toBeCloseTo(500, 0);
    expect(along[2]).toBeCloseTo(1000, 0);

    // Click trên cạnh thứ tư (chiều về) chèn giữa điểm 2 và điểm cuối.
    const onLastSide = { lat: 10, lon: 106 + dLon / 2 };
    expect(waypointInsertIndex(route, pts, onLastSide)).toBe(2);
    // Click trên cạnh đầu chèn giữa điểm 1 và 2.
    expect(waypointInsertIndex(route, pts, { lat: 10 + dLat / 2, lon: 106 })).toBe(1);
  });

  it('tuyến đi–về: waypoint chiều về không bị gán nhầm sang chiều đi', () => {
    const route = outAndBack();
    const waypoints = [at(0), at(500), at(1000), at(500, 3 / 109_000), at(0)];
    const along = waypointAlongDistances(route, waypoints);
    for (let i = 1; i < along.length; i += 1) expect(along[i]!).toBeGreaterThanOrEqual(along[i - 1]!);
    expect(along[1]).toBeCloseTo(500, -1);
    expect(along[3]).toBeGreaterThan(1000);
  });

  it('ít hơn 2 waypoint thì chèn vào cuối', () => {
    expect(waypointInsertIndex(straightRoute(100), [at(0)], at(50))).toBe(1);
    expect(waypointInsertIndex(straightRoute(100), [], at(50))).toBe(0);
  });
});

describe('cutWaypointsAt', () => {
  // Tuyến chữ L: 0 → 100m về bắc → 200m về đông; ba waypoint ở hai đầu và góc.
  const lRoute: RoutePoint[] = [
    { lat: 10.77, lon: 106.7, distance: 0 },
    { lat: 10.771, lon: 106.7, distance: 100 },
    { lat: 10.771, lon: 106.701, distance: 200 },
  ];
  const lWaypoints: GeoPoint[] = lRoute.map(({ lat, lon }) => ({ lat, lon }));

  it('giữ waypoint trước điểm cắt, điểm cắt nằm trên tuyến cũ làm điểm cuối', () => {
    const cut = cutWaypointsAt(lRoute, lWaypoints, 150);
    expect(cut).toHaveLength(3);
    expect(cut.slice(0, 2)).toEqual(lWaypoints.slice(0, 2));
    expect(cut[2]!.lat).toBeCloseTo(10.771, 9);
    expect(cut[2]!.lon).toBeCloseTo(106.7005, 9);
  });

  it('cắt trước waypoint giữa thì bỏ waypoint đó', () => {
    const cut = cutWaypointsAt(lRoute, lWaypoints, 50);
    expect(cut).toHaveLength(2);
    expect(cut[0]).toEqual(lWaypoints[0]);
    expect(cut[1]!.lat).toBeCloseTo(10.7705, 9);
  });

  it('không ngắn hơn tuyến thì trả nguyên', () => {
    expect(cutWaypointsAt(lRoute, lWaypoints, 200)).toEqual(lWaypoints);
    expect(cutWaypointsAt(lRoute, lWaypoints, 500)).toEqual(lWaypoints);
  });
});
