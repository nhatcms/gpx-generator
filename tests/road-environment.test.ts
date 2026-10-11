import { describe, it, expect } from 'vitest';
import {
  ROAD_NOISE,
  AUTO_NOISE_PRESET,
  ENVIRONMENT_ADAPTATION_SECONDS,
  noiseForWayType,
  noiseAlongTrack,
  wayTypeCoverage,
} from '../src/core/models/road-environment';
import { addGpsNoise, decomposeOffsets, NOISE_PRESETS } from '../src/core/models/gps-noise';
import { createRng } from '../src/core/models/random';
import { destination, haversine, distanceToPolyline } from '../src/core/geo';
import type { RoutePoint, TrackPoint } from '../src/core/types';

const BASE = Date.UTC(2026, 9, 11, 6, 30, 0);
const SPEED = 3;

/**
 * Tuyến thẳng hướng bắc, mỗi điểm cách 3m, loại đường đổi theo từng đoạn:
 * `segments` là danh sách [wayType, số điểm].
 */
function routeWithWayTypes(segments: readonly [string | undefined, number][]): RoutePoint[] {
  const out: RoutePoint[] = [];
  let cur = { lat: 10.77, lon: 106.7 };
  let distance = 0;
  for (const [wayType, count] of segments) {
    for (let i = 0; i < count; i += 1) {
      out.push({ ...cur, distance, elevation: 10, ...(wayType ? { wayType } : {}) });
      cur = destination(cur, 0, SPEED);
      distance += SPEED;
    }
  }
  return out;
}

/** Trackpoint 1Hz đi đúng qua các điểm tuyến ở 3 m/s. */
function trackOn(route: readonly RoutePoint[]): TrackPoint[] {
  return route.map((p, i) => ({
    lat: p.lat,
    lon: p.lon,
    elevation: 10,
    time: new Date(BASE + i * 1000),
  }));
}

function rms(values: readonly number[]): number {
  return Math.sqrt(values.reduce((a, b) => a + b * b, 0) / values.length);
}

describe('bảng môi trường theo loại đường', () => {
  it('nhiễu tăng đơn điệu từ trục chính → đường cấp quận → hẻm', () => {
    const chain = ['state_road', 'road', 'footway', 'street'];
    for (let i = 1; i < chain.length; i += 1) {
      const quieter = ROAD_NOISE[chain[i - 1]!]!;
      const louder = ROAD_NOISE[chain[i]!]!;
      expect(louder.horizontalRms, chain[i]).toBeGreaterThan(quieter.horizontalRms);
      expect(louder.crossTrackRatio, chain[i]).toBeGreaterThanOrEqual(quieter.crossTrackRatio);
      expect(louder.multipathRate, chain[i]).toBeGreaterThan(quieter.multipathRate);
    }
  });

  it('trục chính thoáng gần như không có cú nảy, hẻm có hơn một cú mỗi hai phút', () => {
    expect(ROAD_NOISE.state_road!.multipathRate * 60).toBeLessThan(0.1);
    expect(ROAD_NOISE.street!.multipathRate * 120).toBeGreaterThan(1);
  });

  it('không môi trường nào cho phép lệch quá 15m — tiêu chí chấp nhận số 4', () => {
    for (const [name, p] of Object.entries(ROAD_NOISE)) {
      expect(p.maxOffset, name).toBeLessThanOrEqual(15);
    }
  });

  it('loại đường lạ hoặc thiếu rơi về preset nền, không ném lỗi', () => {
    const fallback = NOISE_PRESETS.park!;
    expect(noiseForWayType(undefined, fallback)).toBe(fallback);
    expect(noiseForWayType('unknown', fallback)).toBe(fallback);
    expect(noiseForWayType('ferry', fallback)).toBe(fallback);
    expect(noiseForWayType('street', fallback)).toBe(ROAD_NOISE.street);
  });

  it('khoá preset tự động không trùng với preset nào có sẵn', () => {
    expect(NOISE_PRESETS[AUTO_NOISE_PRESET]).toBeUndefined();
  });
});

describe('noiseAlongTrack — gán môi trường theo đoạn', () => {
  it('tuyến một loại đường cho đúng tham số của loại đó ở mọi điểm', () => {
    const route = routeWithWayTypes([['state_road', 200]]);
    const params = noiseAlongTrack(trackOn(route), route, NOISE_PRESETS.suburban!);
    expect(params).toHaveLength(200);
    for (const p of params) expect(p.horizontalRms).toBe(ROAD_NOISE.state_road!.horizontalRms);
  });

  it('tuyến không có dữ liệu loại đường dùng preset nền', () => {
    const route = routeWithWayTypes([[undefined, 100]]);
    const params = noiseAlongTrack(trackOn(route), route, NOISE_PRESETS.park!);
    for (const p of params) expect(p.horizontalRms).toBe(NOISE_PRESETS.park!.horizontalRms);
  });

  it('ranh giới hai đoạn được làm mượt: biên độ chuyển dần, không nhảy bậc', () => {
    const route = routeWithWayTypes([['state_road', 300], ['street', 300]]);
    const params = noiseAlongTrack(trackOn(route), route, NOISE_PRESETS.suburban!);
    const rmsSeries = params.map((p) => p.horizontalRms);

    // Xa ranh giới: đúng giá trị bảng.
    expect(rmsSeries[100]).toBeCloseTo(ROAD_NOISE.state_road!.horizontalRms, 6);
    expect(rmsSeries[500]).toBeCloseTo(ROAD_NOISE.street!.horizontalRms, 6);
    // Tại ranh giới: ở giữa.
    const mid = (ROAD_NOISE.state_road!.horizontalRms + ROAD_NOISE.street!.horizontalRms) / 2;
    expect(Math.abs(rmsSeries[300]! - mid)).toBeLessThan(0.2);
    // Bước lớn nhất giữa hai giây liên tiếp nhỏ hơn nhiều so với chênh lệch.
    let maxStep = 0;
    for (let i = 1; i < rmsSeries.length; i += 1) {
      maxStep = Math.max(maxStep, Math.abs(rmsSeries[i]! - rmsSeries[i - 1]!));
    }
    const jump = ROAD_NOISE.street!.horizontalRms - ROAD_NOISE.state_road!.horizontalRms;
    expect(maxStep).toBeLessThan(jump / ENVIRONMENT_ADAPTATION_SECONDS);
  });

  it('điểm dừng (trackpoint trùng toạ độ) vẫn tra đúng đoạn đường', () => {
    const route = routeWithWayTypes([['state_road', 50], ['street', 50]]);
    const track = trackOn(route);
    // Đứng yên 30 giây ở điểm 80 (trong đoạn hẻm).
    const stopped = [...track.slice(0, 80)];
    for (let i = 0; i < 30; i += 1) {
      stopped.push({ ...track[80]!, time: new Date(BASE + (80 + i) * 1000) });
    }
    stopped.push(...track.slice(80).map((p, i) => ({ ...p, time: new Date(BASE + (110 + i) * 1000) })));

    const params = noiseAlongTrack(stopped, route, NOISE_PRESETS.suburban!);
    expect(params).toHaveLength(stopped.length);
    expect(params[95]!.horizontalRms).toBeCloseTo(ROAD_NOISE.street!.horizontalRms, 6);
  });

  it('wayTypeCoverage đo phần tuyến có dữ liệu', () => {
    const route = routeWithWayTypes([['road', 50], [undefined, 50]]);
    expect(wayTypeCoverage(route)).toBeCloseTo(0.5, 1);
    expect(wayTypeCoverage(routeWithWayTypes([['unknown', 10]]))).toBe(0);
    expect(wayTypeCoverage([])).toBe(0);
  });
});

describe('addGpsNoise với tham số theo điểm', () => {
  it('đại lộ thẳng gần như không nhiễu, hẻm nhiễu mạnh — trong cùng một chuỗi', () => {
    const route = routeWithWayTypes([['state_road', 1500], ['street', 1500]]);
    const track = trackOn(route);
    const params = noiseAlongTrack(track, route, NOISE_PRESETS.suburban!);
    const { points } = addGpsNoise(track, params, createRng(7), route, 1000);

    const { cross } = decomposeOffsets(track, points);
    // Bỏ 60 giây quanh ranh giới để không đo phần chuyển tiếp.
    const avenue = rms(cross.slice(0, 1440));
    const alley = rms(cross.slice(1560));

    expect(alley / avenue).toBeGreaterThan(1.8);
    // RMS tổng (hai trục) ở đại lộ xấp xỉ horizontalRms của state_road.
    const avenueOffsets = points.slice(0, 1440).map((p, i) => haversine(p, track[i]!));
    expect(Math.abs(rms(avenueOffsets) - ROAD_NOISE.state_road!.horizontalRms) / ROAD_NOISE.state_road!.horizontalRms)
      .toBeLessThan(0.25);
  });

  it('ngưỡng kéo về theo từng điểm: hẻm được nới tới 15m, đại lộ giữ 10m', () => {
    const route = routeWithWayTypes([['state_road', 1500], ['street', 1500]]);
    const track = trackOn(route);
    const violent = noiseAlongTrack(track, route, NOISE_PRESETS.suburban!).map((p) => ({
      ...p,
      multipathRate: 0.3,
      multipathMagnitude: 60,
    }));
    const { points } = addGpsNoise(track, violent, createRng(3), route);

    for (let i = 0; i < 1400; i += 1) {
      expect(distanceToPolyline(points[i]!, route)).toBeLessThanOrEqual(10.001);
    }
    for (let i = 1600; i < points.length; i += 1) {
      expect(distanceToPolyline(points[i]!, route)).toBeLessThanOrEqual(15.001);
    }
  });

  it('mảng tham số đồng nhất cho kết quả như một tham số dùng chung', () => {
    const route = routeWithWayTypes([['road', 400]]);
    const track = trackOn(route);
    const shared = NOISE_PRESETS.urbanCanyon!;
    const a = addGpsNoise(track, shared, createRng(42), route).points;
    const b = addGpsNoise(track, new Array(400).fill(shared), createRng(42), route).points;
    for (let i = 0; i < a.length; i += 1) {
      expect(haversine(a[i]!, b[i]!)).toBeLessThan(1e-6);
    }
  });

  it('mảng tham số sai độ dài bị từ chối', () => {
    const route = routeWithWayTypes([['road', 10]]);
    const track = trackOn(route);
    expect(() => addGpsNoise(track, [NOISE_PRESETS.park!], createRng(1), route)).toThrow();
  });
});
