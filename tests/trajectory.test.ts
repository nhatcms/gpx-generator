import { describe, it, expect } from 'vitest';
import { buildHumanPath, type TrajectoryParams } from '../src/core/models/trajectory';
import { densifyRoute } from '../src/core/route';
import { bearing, destination, haversine, distanceToPolyline } from '../src/core/geo';
import { createRng } from '../src/core/models/random';
import { generateActivity } from '../src/core/generate';
import { DEVICES } from '../src/core/gpx/devices';
import { ACTIVITY_PROFILES } from '../src/core/activities';
import type { ActivityParams, GeoPoint, RoutePoint } from '../src/core/types';

/** Tuyến đi qua các đỉnh cho trước, nối thẳng, chia đều 2m. */
function polylineRoute(vertices: GeoPoint[], wayType = 'road'): RoutePoint[] {
  const out: RoutePoint[] = [];
  let distance = 0;
  vertices.forEach((v, i) => {
    if (i > 0) distance += haversine(vertices[i - 1]!, v);
    out.push({ ...v, distance, elevation: 10, wayType });
  });
  return densifyRoute(out, 2);
}

const ORIGIN = { lat: 10.77, lon: 106.7 };
const EAST = Math.PI / 2;
const NORTH = 0;

/** Tham số quỹ đạo không ngẫu nhiên: chỉ còn lệch lề và bo cua. */
const DETERMINISTIC: TrajectoryParams = {
  ...ACTIVITY_PROFILES.run.trajectory,
  sideSwitchPerKm: 0,
  weaveSd: 0,
  defaultAvoidPerKm: 0,
  avoidPerKm: {},
};

/** Đổi hướng lớn nhất giữa hai bước liên tiếp dài ít nhất `step` mét, độ. */
function maxTurnPerStep(points: readonly GeoPoint[], step: number): number {
  const sampled: GeoPoint[] = [points[0]!];
  for (const p of points) {
    if (haversine(sampled[sampled.length - 1]!, p) >= step) sampled.push(p);
  }
  let worst = 0;
  for (let i = 2; i < sampled.length; i += 1) {
    let turn = Math.abs(bearing(sampled[i - 1]!, sampled[i]!) - bearing(sampled[i - 2]!, sampled[i - 1]!));
    if (turn > Math.PI) turn = 2 * Math.PI - turn;
    worst = Math.max(worst, (turn * 180) / Math.PI);
  }
  return worst;
}

/**
 * Bán kính quay nhỏ nhất của một chuỗi điểm, mét: lấy mẫu mỗi ~1m rồi chia
 * nửa tổng hai cạnh kề cho góc đổi hướng tại đỉnh giữa.
 */
function minTurnRadius(points: readonly GeoPoint[]): number {
  const sampled: GeoPoint[] = [points[0]!];
  for (const p of points) {
    if (haversine(sampled[sampled.length - 1]!, p) >= 1) sampled.push(p);
  }
  let best = Number.POSITIVE_INFINITY;
  for (let i = 2; i < sampled.length; i += 1) {
    let turn = Math.abs(bearing(sampled[i - 1]!, sampled[i]!) - bearing(sampled[i - 2]!, sampled[i - 1]!));
    if (turn > Math.PI) turn = 2 * Math.PI - turn;
    const span = (haversine(sampled[i - 2]!, sampled[i - 1]!) + haversine(sampled[i - 1]!, sampled[i]!)) / 2;
    if (turn > 1e-6) best = Math.min(best, span / turn);
  }
  return best;
}

describe('quỹ đạo người — hình học', () => {
  const corner = destination(ORIGIN, EAST, 200);
  const route = polylineRoute([ORIGIN, corner, destination(corner, NORTH, 200)]);

  it('đi lệch khỏi tim đường đúng khoảng cách vỉa hè của loại đường', () => {
    const path = buildHumanPath(route, { ...DETERMINISTIC, keepSide: 'traffic' }, createRng(1));
    // Giữa đoạn thẳng đầu, xa góc cua.
    const mid = path.filter((p) => p.centerDistance > 60 && p.centerDistance < 140);
    for (const p of mid) {
      expect(distanceToPolyline(p, route)).toBeGreaterThan(4);
      expect(distanceToPolyline(p, route)).toBeLessThan(5);
      expect(p.lateral).toBeGreaterThan(0); // bên phải hướng đi
    }
  });

  it('góc cua vuông thành cung: không còn đổi hướng gấp giữa hai bước 2m', () => {
    const path = buildHumanPath(route, DETERMINISTIC, createRng(1));
    expect(maxTurnPerStep(route, 2)).toBeGreaterThan(80);
    expect(maxTurnPerStep(path, 2)).toBeLessThan(35);
  });

  it('tuyến đi–về: hai chiều nằm hai bên đường, quay đầu là một cung', () => {
    const tip = destination(ORIGIN, EAST, 300);
    const outAndBack = polylineRoute([ORIGIN, tip, destination(tip, EAST + Math.PI, 300)]);
    const path = buildHumanPath(outAndBack, { ...DETERMINISTIC, keepSide: 'traffic' }, createRng(1));

    const outbound = path.filter((p) => p.centerDistance > 50 && p.centerDistance < 250);
    const inbound = path.filter((p) => p.centerDistance > 350 && p.centerDistance < 550);
    let closest = Number.POSITIVE_INFINITY;
    for (const a of outbound) {
      for (const b of inbound) closest = Math.min(closest, haversine(a, b));
    }
    expect(closest).toBeGreaterThan(2);

    // Mũi kim 180° trên tim đường thành cung: bán kính quay không nhỏ hơn
    // bán kính tối thiểu của hồ sơ (cho phép sai số lấy mẫu).
    expect(minTurnRadius(path)).toBeGreaterThan(DETERMINISTIC.minTurnRadius * 0.8);
  });

  it('cùng hạt giống cho cùng quỹ đạo; quỹ đạo ngẫu nhiên vẫn trong hành lang', () => {
    const params = ACTIVITY_PROFILES.run.trajectory;
    const a = buildHumanPath(route, params, createRng(7));
    const b = buildHumanPath(route, params, createRng(7));
    expect(a).toEqual(b);
    for (const p of a) expect(distanceToPolyline(p, route)).toBeLessThan(10);
  });
});

/** Tuyến răng cưa: 90° mỗi 150m, đủ dài cho một buổi chạy ngắn. */
function zigzag(): RoutePoint[] {
  const vertices: GeoPoint[] = [ORIGIN];
  let heading = EAST;
  for (let i = 0; i < 20; i += 1) {
    vertices.push(destination(vertices[vertices.length - 1]!, heading, 150));
    heading = heading === EAST ? NORTH : EAST;
  }
  return polylineRoute(vertices, 'road');
}

const params = (overrides: Partial<ActivityParams> = {}): ActivityParams => ({
  mode: 'run',
  name: 'x',
  startTime: new Date(Date.UTC(2026, 9, 11, 6, 30)),
  targetDistance: 2_950,
  targetDuration: 15 * 60,
  durationBasis: 'moving',
  noisePreset: 'openSky',
  deviceKey: 'garminForerunner',
  fatigueFactor: 0.03,
  simulateStops: true,
  seed: 4242,
  ...overrides,
});

describe('quỹ đạo người — trong toàn chuỗi sinh', () => {
  it('vào cua với gia tốc hướng tâm trong giới hạn của môn, không có góc gập (tiêu chí #4)', () => {
    // Gia tốc hướng tâm = v·ω. Người chạy 3 m/s vòng góc phố bán kính 3m quay
    // ~55° mỗi giây — đó là chuyển động thật; thứ phải chặn là góc gập, nơi
    // v·ω vượt xa khả năng bám đường của cơ thể.
    const { groundTruth } = generateActivity(zigzag(), params(), DEVICES.garminForerunner!);
    const g = groundTruth!;
    const { lateralAccel } = ACTIVITY_PROFILES.run.kinematics;
    let checked = 0;
    let worstTurn = 0;
    for (let i = 2; i < g.length; i += 1) {
      const v1 = haversine(g[i - 2]!, g[i - 1]!);
      const v2 = haversine(g[i - 1]!, g[i]!);
      if (v1 < 1 || v2 < 1) continue;
      let turn = Math.abs(bearing(g[i - 1]!, g[i]!) - bearing(g[i - 2]!, g[i - 1]!));
      if (turn > Math.PI) turn = 2 * Math.PI - turn;
      expect(turn * ((v1 + v2) / 2)).toBeLessThan(lateralAccel * 1.5);
      worstTurn = Math.max(worstTurn, turn);
      checked += 1;
    }
    expect(checked).toBeGreaterThan(500);
    // Tuyến răng cưa 90° mà vệt thật không quay nổi 30°/giây là đã bỏ mất cua.
    expect((worstTurn * 180) / Math.PI).toBeGreaterThan(30);
  });

  it('tắt quỹ đạo người thì vệt thật nằm trên tim đường', () => {
    const route = zigzag();
    const { groundTruth } = generateActivity(
      route,
      params({ disableHumanPath: true }),
      DEVICES.garminForerunner!,
    );
    for (const p of groundTruth!) expect(distanceToPolyline(p, route)).toBeLessThan(0.01);
  });
});
