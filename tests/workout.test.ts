import { describe, it, expect } from 'vitest';
import { planEffort } from '../src/core/models/workout';
import { createRng } from '../src/core/models/random';
import { generateActivity } from '../src/core/generate';
import { DEVICES } from '../src/core/gpx/devices';
import { destination, haversine } from '../src/core/geo';
import { densifyRoute } from '../src/core/route';
import type { ActivityParams, RoutePoint, TrackPoint } from '../src/core/types';

const device = DEVICES.garminForerunner!;

/** Tuyến bằng phẳng, thẳng, để mọi biến thiên tốc độ đến từ bài tập. */
function flatRoute(length: number): RoutePoint[] {
  const start = { lat: 10.77, lon: 106.7 };
  const out: RoutePoint[] = [];
  for (let d = 0; d <= length; d += 10) {
    out.push({ ...destination(start, Math.PI / 2, d), distance: d, elevation: 5, wayType: 'footway' });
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
    seed: 2026,
    ...overrides,
  };
}

/** Tốc độ trung bình trượt `window` giây trên chuyển động thật. */
function smoothedSpeeds(points: readonly TrackPoint[], window = 15): number[] {
  const raw: number[] = [];
  for (let i = 1; i < points.length; i += 1) raw.push(haversine(points[i - 1]!, points[i]!));
  return raw.map((_, i) => {
    const lo = Math.max(0, i - Math.floor(window / 2));
    const hi = Math.min(raw.length, lo + window);
    let sum = 0;
    for (let j = lo; j < hi; j += 1) sum += raw[j]!;
    return sum / (hi - lo);
  });
}

describe('planEffort', () => {
  it('interval: khởi động, đúng số đoạn nhanh, hồi, thả lỏng, phủ kín quãng đường', () => {
    const plan = planEffort(10_000, { kind: 'interval', reps: 6, workDistance: 800, recovery: 'jog', recoverySeconds: 90 }, 3.2, 1.6, createRng(1), false);
    const work = plan.segments.filter((s) => s.label === 'work');
    expect(work).toHaveLength(6);
    for (const s of work) expect(s.end - s.start).toBeCloseTo(800, 6);
    expect(plan.segments[0]!.label).toBe('warmup');
    expect(plan.segments[plan.segments.length - 1]!.label).toBe('cooldown');
    expect(plan.segments[0]!.start).toBe(0);
    expect(plan.segments[plan.segments.length - 1]!.end).toBeCloseTo(10_000, 6);
    for (let i = 1; i < plan.segments.length; i += 1) {
      expect(plan.segments[i]!.start).toBeCloseTo(plan.segments[i - 1]!.end, 6);
    }
  });

  it('interval không vừa quãng đường thì bớt số đoạn và cảnh báo', () => {
    const plan = planEffort(3_000, { kind: 'interval', reps: 6, workDistance: 800, recovery: 'jog', recoverySeconds: 90 }, 3.2, 1.6, createRng(1), false);
    expect(plan.segments.filter((s) => s.label === 'work').length).toBeLessThan(6);
    expect(plan.warnings.join()).toMatch(/đoạn nhanh/);
  });

  it('hồi bằng đứng nghỉ thành điểm dừng giữa các đoạn', () => {
    const plan = planEffort(10_000, { kind: 'interval', reps: 5, workDistance: 400, recovery: 'stand', recoverySeconds: 60 }, 3.2, 1.6, createRng(1), false);
    expect(plan.standStops).toHaveLength(4);
    for (const s of plan.standStops) expect(s.duration).toBe(60);
  });

  it('tăng tốc về đích không áp lên đoạn thả lỏng', () => {
    const steady = planEffort(5_000, { kind: 'steady' }, 3, 1.6, createRng(1), true);
    expect(steady.segments[steady.segments.length - 1]!.label).toBe('kick');
    const tempo = planEffort(5_000, { kind: 'tempo', tempoFraction: 0.5 }, 3, 1.6, createRng(1), true);
    expect(tempo.segments[tempo.segments.length - 1]!.label).toBe('cooldown');
  });
});

describe('buổi tập trong toàn chuỗi sinh', () => {
  it('interval 6×800m cho ra đúng 6 đoạn nhanh trên chuỗi tốc độ (tiêu chí #8)', () => {
    const { groundTruth, summary } = generateActivity(
      flatRoute(10_000),
      params({
        workout: { kind: 'interval', reps: 6, workDistance: 800, recovery: 'jog', recoverySeconds: 90 },
      }),
      device,
    );
    expect(Math.abs(summary.distanceError)).toBeLessThan(0.01);
    const v = smoothedSpeeds(groundTruth!);
    const mean = v.reduce((a, b) => a + b, 0) / v.length;
    // Đếm số lần vượt lên trên ngưỡng nhanh (có trễ để nhiễu không đếm hai lần).
    let fast = false;
    let count = 0;
    for (const s of v) {
      if (!fast && s > mean * 1.12) {
        fast = true;
        count += 1;
      } else if (fast && s < mean * 1.0) {
        fast = false;
      }
    }
    expect(count).toBe(6);
  });

  it('chạy xen đi bộ 4:1 cho tỉ lệ thời gian đi bộ 18–22%', () => {
    const { groundTruth } = generateActivity(
      flatRoute(8_000),
      params({
        targetDistance: 7_900,
        targetDuration: 50 * 60,
        workout: { kind: 'run_walk', runSeconds: 240, walkSeconds: 60 },
      }),
      device,
    );
    const v = smoothedSpeeds(groundTruth!, 5);
    const walking = v.filter((s) => s < 1.9).length / v.length;
    expect(walking).toBeGreaterThan(0.18);
    expect(walking).toBeLessThan(0.22);
  });

  it('tempo: khối giữa buổi nhanh hơn rõ rệt so với khởi động', () => {
    const { groundTruth } = generateActivity(
      flatRoute(10_000),
      params({ workout: { kind: 'tempo', tempoFraction: 0.5 } }),
      device,
    );
    const v = smoothedSpeeds(groundTruth!, 30);
    const at = (fraction: number): number => v[Math.floor(v.length * fraction)]!;
    expect(at(0.5)).toBeGreaterThan(at(0.06) * 1.15);
  });

  it('đứng nghỉ giữa các đoạn được tính là dừng, không phải di chuyển', () => {
    const { summary } = generateActivity(
      flatRoute(10_000),
      params({
        workout: { kind: 'interval', reps: 5, workDistance: 400, recovery: 'stand', recoverySeconds: 60 },
      }),
      device,
    );
    expect(summary.elapsedTime - summary.movingTime).toBeGreaterThan(4 * 60 - 10);
  });
});

describe('khôi phục buổi tập từ phiên lưu', () => {
  it('kiểu hợp lệ giữ lại, trường sai miền về mặc định, kiểu lạ bỏ', async () => {
    const { parseWorkoutSpec } = await import('../src/core/models/workout');
    expect(parseWorkoutSpec({ kind: 'interval', reps: 4, workDistance: 1000, recovery: 'walk', recoverySeconds: 120 }))
      .toEqual({ kind: 'interval', reps: 4, workDistance: 1000, recovery: 'walk', recoverySeconds: 120 });
    expect(parseWorkoutSpec({ kind: 'interval', reps: -3, workDistance: 'x', recovery: 'swim' }))
      .toEqual({ kind: 'interval', reps: 6, workDistance: 800, recovery: 'jog', recoverySeconds: 90 });
    expect(parseWorkoutSpec({ kind: 'yoga' })).toBeUndefined();
    expect(parseWorkoutSpec(null)).toBeUndefined();
  });
});
