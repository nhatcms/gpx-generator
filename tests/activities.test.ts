import { describe, it, expect } from 'vitest';
import { generateActivity } from '../src/core/generate';
import { DEVICES } from '../src/core/gpx/devices';
import { writeGpx } from '../src/core/gpx/writer';
import { destination } from '../src/core/geo';
import { densifyRoute } from '../src/core/route';
import { ACTIVITY_MODES, ACTIVITY_PROFILES, getProfile, isActivityMode, makeSpeedAtGrade } from '../src/core/activities';
import { ORS_PROFILES } from '../src/services/routing/openrouteservice';
import { formatTempo, isPaceReasonable } from '../src/state/format';
import type { ActivityMode, ActivityParams, RoutePoint } from '../src/core/types';

const device = DEVICES.garminForerunner!;

/** Tuyến 6km có một ngọn đồi 40m, vài khúc cua, mặt đường hỗn hợp. */
function route(): RoutePoint[] {
  const out: RoutePoint[] = [];
  let cur = { lat: 10.77, lon: 106.7 };
  for (let d = 0; d <= 6000; d += 10) {
    const progress = d / 6000;
    out.push({
      ...cur,
      distance: d,
      elevation: 10 + 40 * Math.exp(-(((progress - 0.5) * 4) ** 2)),
      wayType: d < 3000 ? 'road' : 'path',
      surface: d < 3000 ? 'asphalt' : 'ground',
    });
    cur = destination(cur, Math.PI / 2 + Math.sin(progress * 6 * Math.PI) * 0.6, 10);
  }
  return densifyRoute(out, 2);
}

/** Tốc độ trung bình điển hình của môn, m/s — giữa khoảng hợp lý. */
function typicalSpeed(mode: ActivityMode): number {
  const [low, high] = getProfile(mode).reasonableSpeed;
  return Math.sqrt(low * high);
}

function params(mode: ActivityMode, overrides: Partial<ActivityParams> = {}): ActivityParams {
  return {
    mode,
    name: 'x',
    startTime: new Date(Date.UTC(2026, 9, 11, 6, 30)),
    targetDistance: 5_900,
    targetDuration: Math.round(5_900 / typicalSpeed(mode)),
    durationBasis: 'moving',
    noisePreset: 'auto',
    deviceKey: 'garminForerunner',
    fatigueFactor: 0.03,
    simulateStops: true,
    seed: 31,
    ...overrides,
  };
}

describe('mọi môn (tiêu chí #7)', () => {
  it('có đủ tám môn, mỗi môn một profile ORS', () => {
    expect(ACTIVITY_MODES).toHaveLength(8);
    for (const mode of ACTIVITY_MODES) {
      expect(ORS_PROFILES[mode]).toMatch(/^(foot|cycling)-[a-z]+$/);
      expect(isActivityMode(mode)).toBe(true);
    }
    expect(isActivityMode('swim')).toBe(false);
    expect(isActivityMode('toString')).toBe(false);
  });

  for (const mode of ACTIVITY_MODES) {
    it(`${mode}: đạt quãng đường và thời gian, ghi đúng loại GPX`, () => {
      const p = params(mode);
      const { activity, summary } = generateActivity(route(), p, device);
      expect(Math.abs(summary.distanceError), 'quãng đường').toBeLessThan(0.01);
      expect(Math.abs(summary.durationError), 'thời gian').toBeLessThan(0.02);
      const gpx = writeGpx(activity, device);
      expect(gpx).toContain(`<type>${ACTIVITY_PROFILES[mode].gpxType}</type>`);
    });
  }
});

describe('tốc độ theo địa hình từng môn', () => {
  const at = (mode: ActivityMode, flat: number, grade: number, surface?: string): number =>
    makeSpeedAtGrade(getProfile(mode), flat, {})(grade, surface);

  it('mọi môn chậm lại khi leo dốc 8%', () => {
    for (const mode of ACTIVITY_MODES) {
      const flat = typicalSpeed(mode);
      expect(at(mode, flat, 0.08), mode).toBeLessThan(at(mode, flat, 0) * 0.9);
    }
  });

  it('đi bộ theo Tobler: nhanh nhất ở dốc xuống nhẹ', () => {
    expect(at('walk', 1.3, -0.05)).toBeGreaterThan(at('walk', 1.3, 0));
    expect(at('walk', 1.3, -0.25)).toBeLessThan(at('walk', 1.3, 0));
  });

  it('trail mất tốc độ trên đất nhiều hơn chạy phố', () => {
    const roadLoss = at('run', 3, 0, 'ground') / at('run', 3, 0);
    const trailLoss = at('trail_run', 3, 0, 'ground') / at('trail_run', 3, 0);
    expect(trailLoss).toBeLessThan(roadLoss);
  });

  it('xe đạp điện: motor bù dốc vừa, giữ tốc độ đều hơn hẳn xe thường', () => {
    const flat = 20 / 3.6;
    const ebikeKept = at('ebike', flat, 0.06) / at('ebike', flat, 0);
    const bikeKept = at('bike', flat, 0.06) / at('bike', flat, 0);
    expect(ebikeKept).toBeGreaterThan(0.6);
    expect(bikeKept).toBeLessThan(0.45);
    // Dốc nhẹ 2%: motor bù đủ, gần như không chậm lại.
    expect(at('ebike', flat, 0.02)).toBeGreaterThan(flat * 0.97);
  });

  it('xe đạp điện: motor không đẩy vượt 25 km/h, xuống dốc thì tự lăn vượt được', () => {
    const flat = 24 / 3.6;
    expect(at('ebike', flat, 0)).toBeLessThanOrEqual(25 / 3.6 + 1e-6);
    expect(at('ebike', flat, -0.06)).toBeGreaterThan(25 / 3.6);
  });

  it('đường trường nhanh hơn địa hình cùng công suất', () => {
    expect(at('bike_road', 8, 0)).toBeGreaterThan(at('bike_mtb', 8, 0) * 0.99);
    expect(at('bike_road', 8, -0.04)).toBeGreaterThan(at('bike_mtb', 8, -0.04));
  });
});

describe('giao diện theo hồ sơ môn', () => {
  it('xe đạp hiển thị km/h, người đi hiển thị phút/km', () => {
    expect(formatTempo('ebike', 20_000, 3600)).toMatch(/km\/h/);
    expect(formatTempo('hike', 5_000, 3600)).toMatch(/\/km/);
  });

  it('khoảng nhịp độ hợp lý khác nhau theo môn', () => {
    // 15:00/km: chậm với chạy phố, bình thường với đi bộ.
    expect(isPaceReasonable('run', 900)).toBe(false);
    expect(isPaceReasonable('walk', 900)).toBe(true);
    // 2:30/km — biên của chạy bộ.
    expect(isPaceReasonable('run', 150)).toBe(true);
  });

  it('leo núi: nghỉ chân dài, không phải dừng uống nước vài chục giây', () => {
    const p = params('hike', { targetDuration: 2 * 3600, targetDistance: 5_900 });
    const { summary } = generateActivity(route(), p, device);
    expect(summary.elapsedTime - summary.movingTime).toBeGreaterThan(150);
  });
});

describe('thời gian của người tập bình thường', () => {
  it('chạy dài hơn thì pace chậm hơn (Riegel)', async () => {
    const { estimateTypicalDuration } = await import('../src/core/activities');
    const t5 = estimateTypicalDuration('run', 5_000);
    const t10 = estimateTypicalDuration('run', 10_000);
    expect(t10).toBeGreaterThan(2 * t5);
    expect(t10).toBeLessThan(2.2 * t5);
    // 5km khoảng 30–35 phút với người chạy phong trào.
    expect(t5).toBeGreaterThan(30 * 60);
    expect(t5).toBeLessThan(35 * 60);
  });

  it('mỗi môn cho tốc độ nằm trong khoảng hợp lý của môn', async () => {
    const { estimateTypicalDuration } = await import('../src/core/activities');
    for (const mode of ACTIVITY_MODES) {
      const speed = 10_000 / estimateTypicalDuration(mode, 10_000);
      const [low, high] = getProfile(mode).reasonableSpeed;
      expect(speed, mode).toBeGreaterThan(low);
      expect(speed, mode).toBeLessThan(high);
    }
  });

  it('tuyến có đồi lâu hơn tuyến phẳng cùng chiều dài; tuyến ngắn hơn quãng đường thì co giãn', async () => {
    const { estimateTypicalDuration } = await import('../src/core/activities');
    const make = (rise: number): RoutePoint[] =>
      Array.from({ length: 301 }, (_, i) => ({
        ...destination({ lat: 10.77, lon: 106.7 }, Math.PI / 2, i * 20),
        distance: i * 20,
        elevation: 10 + rise * Math.sin((Math.PI * i) / 300),
      }));
    const flat = estimateTypicalDuration('run', 6_000, make(0));
    const hilly = estimateTypicalDuration('run', 6_000, make(150));
    expect(hilly).toBeGreaterThan(flat * 1.05);
    // Tuyến 6km dùng cho quãng đường 12km: gấp đôi thời gian (chưa tính Riegel).
    const doubled = estimateTypicalDuration('walk', 12_000, make(0));
    expect(doubled / estimateTypicalDuration('walk', 6_000, make(0))).toBeCloseTo(2, 1);
    // Làm tròn 10 giây.
    expect(flat % 10).toBe(0);
  });
});
