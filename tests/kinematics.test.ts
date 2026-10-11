import { describe, it, expect } from 'vitest';
import { applyKinematics, speedFromProfile } from '../src/core/models/kinematics';
import { lagFilter, planGaits, toblerFactor } from '../src/core/models/locomotion';
import { generateActivity } from '../src/core/generate';
import { DEVICES } from '../src/core/gpx/devices';
import { ACTIVITY_PROFILES } from '../src/core/activities';
import { destination, haversine } from '../src/core/geo';
import { densifyRoute } from '../src/core/route';
import type { ActivityMode, ActivityParams, RoutePoint, TrackPoint } from '../src/core/types';

const grid = (n: number, step = 2): number[] => Array.from({ length: n }, (_, i) => i * step);

describe('applyKinematics', () => {
  const params = { accel: 0.8, brake: 1.2, lateralAccel: 2.5 };

  it('tôn trọng giới hạn tăng tốc và phanh, dừng hẳn ở điểm dừng', () => {
    const d = grid(500);
    const target = d.map((x) => (x > 300 && x < 400 ? 1.5 : 3.5));
    const v = applyKinematics(d, target, d.map(() => 0), params, {
      stopDistances: [600],
      startSpeed: 0,
      endSpeed: 0,
    });
    expect(v[0]).toBe(0);
    expect(v[300]).toBe(0);
    expect(v[v.length - 1]).toBe(0);
    for (let i = 1; i < v.length; i += 1) {
      const a = (v[i]! ** 2 - v[i - 1]! ** 2) / (2 * (d[i]! - d[i - 1]!));
      expect(a).toBeLessThanOrEqual(params.accel + 1e-9);
      expect(a).toBeGreaterThanOrEqual(-params.brake - 1e-9);
      expect(v[i]).toBeLessThanOrEqual(target[i]! + 1e-9);
    }
  });

  it('chậm lại ở cua theo √(a/κ)', () => {
    const d = grid(200);
    const curvature = d.map((x) => (x > 190 && x < 210 ? 1 / 4 : 0)); // bán kính 4m
    const v = applyKinematics(d, d.map(() => 4), curvature, params, {
      stopDistances: [],
      startSpeed: 4,
      endSpeed: 4,
    });
    expect(v[100]).toBeCloseTo(Math.sqrt(2.5 * 4), 6);
    expect(v[50]).toBe(4);
  });

  it('nội suy theo v² cho tốc độ đúng ngay sau điểm dừng', () => {
    const d = [0, 2];
    const v = [0, Math.sqrt(2 * 0.8 * 2)];
    // Sau 0,5m với gia tốc 0,8: v = √(2·0,8·0,5) ≈ 0,89 — nội suy v sẽ cho 0,45.
    expect(speedFromProfile(d, v, { index: 0 }, 0.5)).toBeCloseTo(Math.sqrt(0.8), 6);
  });
});

describe('locomotion', () => {
  it('Tobler: 1 trên đường bằng, nhanh nhất ở dốc xuống nhẹ, chậm dần khi leo', () => {
    expect(toblerFactor(0)).toBeCloseTo(1, 9);
    expect(toblerFactor(-0.05)).toBeGreaterThan(1);
    expect(toblerFactor(0.15)).toBeLessThan(toblerFactor(0.05));
  });

  it('bộ lọc trễ là nhân quả: chưa tới bậc thì chưa đổi', () => {
    const d = grid(100);
    const out = lagFilter(d, d.map((x) => (x >= 100 ? 1 : 0)), 20);
    expect(out[49]).toBe(0);
    expect(out[51]!).toBeGreaterThan(0);
    expect(out[51]!).toBeLessThan(0.5);
    expect(out[99]!).toBeGreaterThan(0.9);
  });

  it('đổi kiểu có trễ: không bật tắt khi độ dốc dao động quanh ngưỡng', () => {
    const d = grid(300);
    const grades = d.map((x) => (x < 100 ? 0 : 0.14 + 0.03 * Math.sin(x / 3)));
    const gaits = planGaits(d, grades, ACTIVITY_PROFILES.run.locomotion);
    let switches = 0;
    for (let i = 1; i < gaits.length; i += 1) if (gaits[i] !== gaits[i - 1]) switches += 1;
    expect(gaits[20]).toBe('primary');
    expect(switches).toBeLessThanOrEqual(1);
  });
});

/** 1,5km bằng rồi 400m dốc 20% rồi 1km bằng. */
function steepRoute(): RoutePoint[] {
  const start = { lat: 10.77, lon: 106.7 };
  const out: RoutePoint[] = [];
  const elevationAt = (d: number): number =>
    d < 1500 ? 10 : d < 1900 ? 10 + (d - 1500) * 0.2 : 90;
  for (let d = 0; d <= 2900; d += 10) {
    out.push({ ...destination(start, Math.PI / 2, d), distance: d, elevation: elevationAt(d) });
  }
  return densifyRoute(out, 2);
}

function speeds(points: readonly TrackPoint[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < points.length; i += 1) out.push(haversine(points[i - 1]!, points[i]!));
  return out;
}

const baseParams = (mode: ActivityMode, overrides: Partial<ActivityParams> = {}): ActivityParams => ({
  mode,
  name: 'x',
  startTime: new Date(Date.UTC(2026, 9, 11, 6, 30)),
  targetDistance: 2_880,
  targetDuration: mode === 'run' ? 17 * 60 : 9 * 60,
  durationBasis: 'moving',
  noisePreset: 'openSky',
  deviceKey: 'garminForerunner',
  fatigueFactor: 0.03,
  simulateStops: true,
  seed: 99,
  ...overrides,
});

describe('động học trong toàn chuỗi sinh', () => {
  for (const mode of ['run', 'bike'] as const) {
    it(`${mode}: gia tốc mỗi giây nằm trong giới hạn của hồ sơ (tiêu chí #5)`, () => {
      const { groundTruth } = generateActivity(steepRoute(), baseParams(mode), DEVICES.garminForerunner!);
      const v = speeds(groundTruth!);
      const { accel, brake } = ACTIVITY_PROFILES[mode].kinematics;
      for (let i = 1; i < v.length; i += 1) {
        const a = v[i]! - v[i - 1]!;
        expect(a).toBeLessThan(accel * 1.1 + 0.05);
        expect(a).toBeGreaterThan(-brake * 1.1 - 0.05);
      }
      // Xuất phát từ đứng yên.
      expect(v[0]!).toBeLessThan(1);
    });
  }

  it('chạy lên dốc 20% thì chuyển sang đi bộ', () => {
    const { groundTruth } = generateActivity(steepRoute(), baseParams('run'), DEVICES.garminForerunner!);
    const g = groundTruth!;
    const start = g[0]!;
    // Vị trí dọc tuyến xấp xỉ bằng khoảng cách thẳng tới điểm đầu (tuyến thẳng).
    const onClimb = speeds(g).filter((_, i) => {
      const along = haversine(start, g[i]!);
      return along > 1650 && along < 1850;
    });
    const flat = speeds(g).filter((_, i) => {
      const along = haversine(start, g[i]!);
      return along > 500 && along < 1300;
    });
    const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
    expect(mean(onClimb)).toBeLessThan(ACTIVITY_PROFILES.run.locomotion.walkFlatSpeed);
    expect(mean(flat)).toBeGreaterThan(2.3);
  });
});
