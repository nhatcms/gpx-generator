import { describe, it, expect } from 'vitest';
import { generateActivity } from '../src/core/generate';
import { DEVICES } from '../src/core/gpx/devices';
import { destination, haversine } from '../src/core/geo';
import { densifyRoute } from '../src/core/route';
import type { ActivityMode, ActivityParams, RoutePoint } from '../src/core/types';

const device = DEVICES.garminForerunner!;

function route(length: number, elevationAt: (d: number) => number = () => 5): RoutePoint[] {
  const start = { lat: 10.77, lon: 106.7 };
  const out: RoutePoint[] = [];
  for (let d = 0; d <= length; d += 10) {
    out.push({ ...destination(start, Math.PI / 2, d), distance: d, elevation: elevationAt(d), wayType: 'footway' });
  }
  return densifyRoute(out, 2);
}

function params(overrides: Partial<ActivityParams>): ActivityParams {
  return {
    mode: 'run',
    name: 'x',
    startTime: new Date(Date.UTC(2026, 9, 11, 6, 30)),
    targetDistance: 9_900,
    targetDuration: 52 * 60,
    durationBasis: 'moving',
    noisePreset: 'openSky',
    deviceKey: 'garminForerunner',
    fatigueFactor: 0.03,
    simulateStops: false,
    simplifyTolerance: 0,
    seed: 7,
    biometrics: { averageHeartRate: 150, maxHeartRate: 185, averageCadence: 86 },
    ...overrides,
  };
}

const mean = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

describe('nhịp tim theo nỗ lực (tiêu chí #9)', () => {
  it('trễ sau thay đổi nỗ lực: tương quan chéo tốc độ → nhịp tim đạt đỉnh ở trễ 15–60 giây', () => {
    const { activity, groundTruth } = generateActivity(
      route(10_000),
      params({
        workout: { kind: 'interval', reps: 6, workDistance: 800, recovery: 'jog', recoverySeconds: 120 },
      }),
      device,
    );
    const g = groundTruth!;
    const hrByTime = new Map(activity.points.map((p) => [p.time.getTime(), p.heartRate!]));
    const speed: number[] = [];
    const hr: number[] = [];
    for (let i = 1; i < g.length; i += 1) {
      const h = hrByTime.get(g[i]!.time.getTime());
      if (h === undefined) continue;
      speed.push(haversine(g[i - 1]!, g[i]!));
      hr.push(h);
    }
    const ms = mean(speed);
    const mh = mean(hr);
    let bestLag = 0;
    let best = Number.NEGATIVE_INFINITY;
    for (let lag = 0; lag <= 120; lag += 1) {
      let sum = 0;
      for (let i = 0; i + lag < hr.length; i += 1) sum += (speed[i]! - ms) * (hr[i + lag]! - mh);
      if (sum > best) {
        best = sum;
        bestLag = lag;
      }
    }
    expect(bestLag).toBeGreaterThanOrEqual(15);
    expect(bestLag).toBeLessThanOrEqual(60);
  });

  it('trung bình khớp số nhập, không vượt tối đa', () => {
    const { activity } = generateActivity(route(10_000), params({ simulateStops: true }), device);
    const hr = activity.points.map((p) => p.heartRate!);
    expect(Math.abs(mean(hr) - 150)).toBeLessThan(2);
    expect(Math.max(...hr)).toBeLessThanOrEqual(185);
  });

  it('dừng hẳn thì nhịp tim hạ dần', () => {
    const { activity, stopIntervals } = generateActivity(
      route(10_000),
      params({
        workout: { kind: 'interval', reps: 4, workDistance: 600, recovery: 'stand', recoverySeconds: 90 },
      }),
      device,
    );
    expect(stopIntervals.length).toBeGreaterThan(0);
    for (const s of stopIntervals) {
      const first = activity.points[s.startIndex]!.heartRate!;
      const last = activity.points[s.endIndex]!.heartRate!;
      expect(last).toBeLessThan(first - 5);
    }
  });

  it('sinh trắc vẫn tắt mặc định', () => {
    const { activity } = generateActivity(route(3_000), params({ targetDistance: 2_950, targetDuration: 15 * 60, biometrics: undefined }), device);
    expect(activity.points.every((p) => p.heartRate === undefined && p.cadence === undefined)).toBe(true);
  });
});

describe('cadence theo kiểu di chuyển', () => {
  it('trung bình (không tính số 0) khớp số nhập', () => {
    const { activity } = generateActivity(route(10_000), params({ simulateStops: true }), device);
    const active = activity.points.map((p) => p.cadence!).filter((c) => c > 0);
    expect(Math.abs(mean(active) - 86)).toBeLessThan(2);
  });

  it('chạy xen đi bộ: nhịp bước khi đi thấp hẳn khi chạy', () => {
    const { activity, groundTruth } = generateActivity(
      route(8_000),
      params({
        targetDistance: 7_900,
        targetDuration: 50 * 60,
        workout: { kind: 'run_walk', runSeconds: 240, walkSeconds: 60 },
      }),
      device,
    );
    const g = groundTruth!;
    const cadenceByTime = new Map(activity.points.map((p) => [p.time.getTime(), p.cadence!]));
    const walking: number[] = [];
    const running: number[] = [];
    for (let i = 1; i < g.length; i += 1) {
      const c = cadenceByTime.get(g[i]!.time.getTime());
      if (c === undefined) continue;
      const v = haversine(g[i - 1]!, g[i]!);
      if (v < 1.7) walking.push(c);
      else if (v > 2.5) running.push(c);
    }
    expect(mean(walking)).toBeLessThan(mean(running) * 0.75);
  });

  for (const mode of ['bike', 'bike_road'] as ActivityMode[]) {
    it(`${mode}: thả trôi đổ dốc thì cadence bằng 0`, () => {
      // 3km leo 4% rồi 3km đổ dốc 6%.
      const hill = (d: number): number => (d < 3000 ? 10 + d * 0.04 : 130 - (d - 3000) * 0.06);
      const { activity, groundTruth } = generateActivity(
        route(6_000, hill),
        params({ mode, targetDistance: 5_950, targetDuration: 18 * 60, biometrics: { averageCadence: 85 } }),
        device,
      );
      const g = groundTruth!;
      const cadenceByTime = new Map(activity.points.map((p) => [p.time.getTime(), p.cadence]));
      const start = g[0]!;
      const descending = g.filter((p) => haversine(start, p) > 3300 && haversine(start, p) < 5700);
      const zeros = descending.filter((p) => cadenceByTime.get(p.time.getTime()) === 0).length;
      expect(zeros / descending.length).toBeGreaterThan(0.5);
    });
  }
});

describe('heartRateRange (chạy đôi)', () => {
  it('chặn nhịp tim trong khoảng và giữ trung bình giữa khoảng', () => {
    const result = generateActivity(route(5_000), params({
      targetDistance: 4_900, targetDuration: 26 * 60,
      biometrics: { averageHeartRate: 156, maxHeartRate: 170, heartRateRange: { min: 140, max: 170 } },
    }), device);
    const hr = result.activity.points.map((p) => p.heartRate!);
    expect(Math.min(...hr)).toBeGreaterThanOrEqual(140);
    expect(Math.max(...hr)).toBeLessThanOrEqual(170);
    expect(mean(hr)).toBeGreaterThan(145);
    expect(mean(hr)).toBeLessThan(165);
  });
});
