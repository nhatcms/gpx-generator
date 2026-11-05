import { describe, it, expect } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import { DEFAULT_PAIR_CONFIG, generatePairDay, offsetRouteLaterally, planPairDay, validatePairConfig, type PairRunConfig } from '../src/core/pair-run';
import { buildPairZip, pairFilenames } from '../src/core/pair-zip';
import { validateActivity } from '../src/core/gpx/validate';
import { DEVICES } from '../src/core/gpx/devices';
import { createRng } from '../src/core/models/random';
import { destination, distanceToPolyline } from '../src/core/geo';
import { densifyRoute } from '../src/core/route';
import type { ActivityParams, RoutePoint } from '../src/core/types';

const device = DEVICES.garminForerunner!;

function route(length: number): RoutePoint[] {
  const start = { lat: 10.77, lon: 106.7 };
  const out: RoutePoint[] = [];
  for (let d = 0; d <= length; d += 10) {
    out.push({ ...destination(start, Math.PI / 2, d), distance: d, elevation: 5, wayType: 'footway' });
  }
  return densifyRoute(out, 2);
}

const base: ActivityParams = {
  mode: 'run',
  name: 'Chạy đôi',
  startTime: new Date(2026, 10, 5, 6, 30),
  targetDistance: 5_000,
  targetDuration: 5_000 * 0.514,
  durationBasis: 'moving',
  noisePreset: 'openSky',
  deviceKey: 'garminForerunner',
  fatigueFactor: 0.03,
  simulateStops: false,
  simplifyTolerance: 0,
  seed: 1,
};
const day = { startTime: base.startTime, targetDistance: 5_000, targetDuration: base.targetDuration };
const config: PairRunConfig = { ...DEFAULT_PAIR_CONFIG, startOffset: { min: 5, max: 180 }, seed: 42 };

describe('planPairDay', () => {
  it('lệch giờ B nằm trong [min, max] và B không xuất phát trước A', () => {
    for (let seed = 1; seed <= 50; seed += 1) {
      const plan = planPairDay({ ...config, seed }, day, 0, base);
      expect(plan.startOffsetSec).toBeGreaterThanOrEqual(5);
      expect(plan.startOffsetSec).toBeLessThanOrEqual(180);
      expect(plan.paramsB.startTime.getTime() - plan.paramsA.startTime.getTime()).toBe(plan.startOffsetSec * 1000);
    }
  });

  it('chênh pace khác 0 nhưng không vượt mức tối đa', () => {
    for (let seed = 1; seed <= 50; seed += 1) {
      const plan = planPairDay({ ...config, seed, maxPaceGap: 0.05 }, day, 0, base);
      const gap = Math.abs(plan.paramsB.targetDuration / plan.paramsA.targetDuration - 1);
      expect(gap).toBeGreaterThan(0);
      expect(gap).toBeLessThanOrEqual(0.05 + 1e-9);
    }
  });

  it('tái lập theo hạt giống, và mỗi ngày một kết quả khác', () => {
    const a = planPairDay(config, day, 0, base);
    expect(planPairDay(config, day, 0, base)).toEqual(a);
    expect(planPairDay(config, day, 1, base).startOffsetSec === a.startOffsetSec &&
      planPairDay(config, day, 1, base).paramsA.seed === a.paramsA.seed).toBe(false);
  });
});

describe('validatePairConfig', () => {
  it('chấp nhận mặc định, bắt khoảng ngược và nhịp tim vô lý', () => {
    expect(validatePairConfig(DEFAULT_PAIR_CONFIG)).toEqual([]);
    expect(validatePairConfig({ ...config, startOffset: { min: 60, max: 5 } })).not.toEqual([]);
    expect(validatePairConfig({ ...config, heartRateA: { min: 170, max: 140 } })).not.toEqual([]);
    expect(validatePairConfig({ ...config, maxPaceGap: 0.9 })).not.toEqual([]);
  });
});

describe('offsetRouteLaterally', () => {
  const r = route(3_000);
  const amplitude = 4;
  const shifted = offsetRouteLaterally(r, amplitude, createRng(9));

  it('không vượt biên độ so với tuyến gốc', () => {
    const worst = Math.max(...shifted.map((p) => distanceToPolyline(p, r)));
    expect(worst).toBeLessThanOrEqual(amplitude + 0.05);
    expect(worst).toBeGreaterThan(0.2);
  });

  it('đổi mượt: độ lệch giữa hai điểm cách 2m kề nhau không nhảy', () => {
    const dense = densifyRoute(r, 2);
    const side = shifted.map((p, i) => {
      const q = dense[Math.min(i, dense.length - 1)]!;
      return (p.lat - q.lat) * 111_320;
    });
    let maxStep = 0;
    for (let i = 1; i < side.length; i += 1) maxStep = Math.max(maxStep, Math.abs(side[i]! - side[i - 1]!));
    expect(maxStep).toBeLessThan(0.3);
  });
});

describe('generatePairDay', () => {
  const r = route(5_200);
  const out = generatePairDay(r, config, day, 0, { ...base, biometrics: { averageCadence: 85 } }, device);

  it('hai file hợp lệ, B xuất phát đúng độ lệch', () => {
    expect(validateActivity(out.a.activity)).toEqual([]);
    expect(validateActivity(out.b.activity)).toEqual([]);
    const dt = out.b.activity.points[0]!.time.getTime() - out.a.activity.points[0]!.time.getTime();
    expect(dt).toBe(out.plan.startOffsetSec * 1000);
  });

  it('pace B lệch A đúng chiều và trong mức tối đa', () => {
    const gap = out.b.summary.movingTime / out.a.summary.movingTime - 1;
    expect(Math.abs(gap)).toBeLessThanOrEqual(config.maxPaceGap + 0.02);
    expect(Math.sign(gap)).toBe(Math.sign(out.plan.paceGap));
  });

  it('nhịp tim mỗi người nằm trong khoảng riêng và liên tục', () => {
    for (const [result, range] of [[out.a, config.heartRateA], [out.b, config.heartRateB]] as const) {
      const hr = result.activity.points.map((p) => p.heartRate!);
      expect(hr.every((v) => v !== undefined)).toBe(true);
      expect(Math.min(...hr)).toBeGreaterThanOrEqual(range.min);
      expect(Math.max(...hr)).toBeLessThanOrEqual(range.max);
      const mean = hr.reduce((a, b) => a + b, 0) / hr.length;
      expect(mean).toBeGreaterThan(range.min);
      expect(mean).toBeLessThan(range.max);
      // Không nhảy: chuỗi thưa sau thinning vẫn đổi < 3 bpm/giây.
      for (let i = 1; i < hr.length; i += 1) {
        const secs = (result.activity.points[i]!.time.getTime() - result.activity.points[i - 1]!.time.getTime()) / 1000;
        expect(Math.abs(hr[i]! - hr[i - 1]!)).toBeLessThanOrEqual(3 * Math.max(1, secs));
      }
    }
  });

  it('cùng cấu hình và hạt giống cho cùng kết quả', () => {
    const again = generatePairDay(r, config, day, 0, { ...base, biometrics: { averageCadence: 85 } }, device);
    expect(again.b.activity.points).toEqual(out.b.activity.points);
  });
});

describe('ZIP', () => {
  it('đặt tên theo ngày, thêm giờ phút khi trùng ngày', () => {
    const names = pairFilenames([new Date(2026, 10, 5, 6, 30), new Date(2026, 10, 6, 6, 30)]);
    expect(names[0]).toEqual({ a: '2026-11-05_A.gpx', b: '2026-11-05_B.gpx' });
    const same = pairFilenames([new Date(2026, 10, 5, 6, 30), new Date(2026, 10, 5, 17, 5)]);
    expect(same[0]!.a).toBe('2026-11-05_0630_A.gpx');
    expect(same[1]!.b).toBe('2026-11-05_1705_B.gpx');
  });

  it('chứa đủ 2×N file GPX hợp lệ', () => {
    const r = route(3_100);
    const small = { ...day, targetDistance: 3_000, targetDuration: 3_000 * 0.514 };
    const days = [0, 1, 2].map((i) =>
      generatePairDay(r, config, { ...small, startTime: new Date(2026, 10, 5 + i, 6, 30) }, i, { ...base, targetDistance: 3_000 }, device),
    );
    const { zip } = buildPairZip(days.map((d) => ({ a: d.a.activity, b: d.b.activity })), device);
    const files = unzipSync(zip);
    expect(Object.keys(files).sort()).toEqual([
      '2026-11-05_A.gpx', '2026-11-05_B.gpx', '2026-11-06_A.gpx', '2026-11-06_B.gpx', '2026-11-07_A.gpx', '2026-11-07_B.gpx',
    ]);
    for (const data of Object.values(files)) expect(strFromU8(data)).toContain('<gpx');
  });
});
