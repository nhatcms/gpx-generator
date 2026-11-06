import { describe, it, expect } from 'vitest';
import {
  analyzeTrack,
  estimateCorrelationTime,
  detectMultipathEvents,
  highFrequencyEnergyRatio,
  decomposeResiduals,
} from '../src/core/analysis';
import { createRng } from '../src/core/models/random';
import { fromPhysical, generateOUSeries } from '../src/core/models/ornstein-uhlenbeck';
import { generateActivity } from '../src/core/generate';
import { destination } from '../src/core/geo';
import { DEVICES } from '../src/core/gpx/devices';
import type { ActivityParams, RoutePoint } from '../src/core/types';
import type { ParsedTrackPoint } from '../src/core/gpx/parse';

const BASE = Date.UTC(2026, 9, 11, 6, 30, 0);

describe('estimateCorrelationTime', () => {
  it('khôi phục đúng thời gian tương quan của chuỗi OU đã biết', () => {
    for (const tau of [20, 40, 60]) {
      const rng = createRng(tau);
      const series = generateOUSeries(6000, 1, fromPhysical(tau, 4), rng);
      const measured = estimateCorrelationTime(series);
      expect(Math.abs(measured - tau) / tau, `tau=${tau}`).toBeLessThan(0.3);
    }
  });

  it('nhiễu trắng cho thời gian tương quan rất ngắn', () => {
    const rng = createRng(1);
    const white = Array.from({ length: 5000 }, () => rng.gaussian());
    // Đây là phép đo phân biệt nhiễu có tương quan với nhiễu trắng.
    expect(estimateCorrelationTime(white)).toBeLessThan(3);
  });
});

describe('highFrequencyEnergyRatio', () => {
  it('nhiễu trắng phân bố năng lượng đều, chuỗi OU dồn về tần số thấp', () => {
    const rng = createRng(7);
    const white = Array.from({ length: 1024 }, () => rng.gaussian());
    const ou = generateOUSeries(1024, 1, fromPhysical(40, 1), createRng(7));

    const whiteEnergy = highFrequencyEnergyRatio(white);
    const ouEnergy = highFrequencyEnergyRatio(ou);

    expect(ouEnergy).toBeLessThan(whiteEnergy);
    // Dữ liệu thật có năng lượng tập trung ở tần số thấp.
    expect(ouEnergy).toBeLessThan(0.2);
    expect(whiteEnergy).toBeGreaterThan(0.6);
  });

  it('chuỗi quá ngắn trả 0 thay vì lỗi', () => {
    expect(highFrequencyEnergyRatio([1, 2, 3])).toBe(0);
  });
});

describe('detectMultipathEvents', () => {
  it('đếm được các cú nảy cấy vào chuỗi nền', () => {
    const rng = createRng(3);
    const series = generateOUSeries(3000, 1, fromPhysical(30, 2), rng);
    // Cấy 5 cú nảy biên độ lớn.
    for (const at of [300, 800, 1400, 2000, 2600]) {
      series[at] = 25;
      series[at + 1] = 18;
    }
    const { count, magnitudes } = detectMultipathEvents(series);
    expect(count).toBeGreaterThanOrEqual(4);
    expect(Math.max(...magnitudes)).toBeGreaterThan(15);
  });

  it('chuỗi trơn không có cú nảy giả', () => {
    const smooth = Array.from({ length: 1000 }, (_, i) => Math.sin(i / 50) * 3);
    expect(detectMultipathEvents(smooth).count).toBe(0);
  });

  it('chuỗi hằng không chia cho 0', () => {
    expect(detectMultipathEvents(new Array(100).fill(5)).count).toBe(0);
  });
});

describe('decomposeResiduals', () => {
  it('tách đúng thành phần dọc và ngang trục trên tuyến thẳng hướng bắc', () => {
    const observed: { lat: number; lon: number }[] = [];
    const smoothed: { lat: number; lon: number }[] = [];
    let cur = { lat: 10.77, lon: 106.7 };

    for (let i = 0; i < 100; i += 1) {
      smoothed.push({ ...cur });
      // Lệch 5m về phía đông — với tuyến hướng bắc, đó là lệch ngang trục.
      observed.push(destination(cur, Math.PI / 2, 5));
      cur = destination(cur, 0, 10);
    }

    const { along, cross } = decomposeResiduals(observed, smoothed);
    const meanAlong = along.reduce((a, b) => a + Math.abs(b), 0) / along.length;
    const meanCross = cross.reduce((a, b) => a + Math.abs(b), 0) / cross.length;

    expect(meanCross).toBeGreaterThan(4);
    expect(meanAlong).toBeLessThan(1);
  });
});

describe('analyzeTrack — trên file do chính ứng dụng sinh', () => {
  function syntheticRoute(length = 6000, spacing = 5): RoutePoint[] {
    const out: RoutePoint[] = [];
    let cur = { lat: 10.77, lon: 106.7 };
    const n = Math.floor(length / spacing);
    for (let i = 0; i < n; i += 1) {
      const progress = i / n;
      out.push({
        lat: cur.lat,
        lon: cur.lon,
        distance: i * spacing,
        elevation: 10 + 25 * Math.exp(-(((progress - 0.5) * 4) ** 2)),
      });
      cur = destination(cur, Math.sin(progress * 6 * Math.PI) * 0.8, spacing);
    }
    return out;
  }

  function params(overrides: Partial<ActivityParams> = {}): ActivityParams {
    return {
      mode: 'run',
      name: 'Phân tích',
      startTime: new Date(BASE),
      targetDistance: 6000,
      targetDuration: 30 * 60,
      durationBasis: 'moving',
      noisePreset: 'suburban',
      deviceKey: 'garminForerunner',
      fatigueFactor: 0.03,
      simulateStops: false,
      seed: 4242,
      ...overrides,
    };
  }

  it('nhận ra 100% timestamp giây chẵn', () => {
    const { activity } = generateActivity(syntheticRoute(), params(), DEVICES.garminForerunner!);
    const points: ParsedTrackPoint[] = activity.points.map((p) => ({
      lat: p.lat,
      lon: p.lon,
      elevation: p.elevation,
      time: p.time,
    }));

    const stats = analyzeTrack(points);
    // Phép kiểm rẻ nhất và dứt khoát nhất trong cả bộ.
    expect(stats.sampling.integerSecondRatio).toBe(1);
  });

  it('đo được thời gian tương quan nhiễu khác 0 rõ rệt', () => {
    // Bộ ước lượng dùng cửa sổ tính theo số điểm: trên file 1 Hz 15 điểm chỉ là
    // 15 giây, ngắn hơn thời gian tương quan cần đo — dùng file thưa của Smart Recording.
    const { activity } = generateActivity(
      syntheticRoute(),
      params({ deviceKey: 'garminSmartRecording' }),
      DEVICES.garminSmartRecording!,
    );
    const points: ParsedTrackPoint[] = activity.points.map((p) => ({
      lat: p.lat,
      lon: p.lon,
      elevation: p.elevation,
      time: p.time,
    }));

    const stats = analyzeTrack(points);
    // Nhiễu mô hình có tương quan, nên con số này phải vượt xa nhiễu trắng.
    expect(stats.noise.correlationTime).toBeGreaterThan(3);
    expect(stats.noise.horizontalRms).toBeGreaterThan(0);
  });

  it('preset nhiễu mạnh cho RMS lớn hơn preset trống trải', () => {
    // Đo trên chuỗi 1Hz dày (tolerance 0). Trên chuỗi đã thinning mạnh, cửa
    // sổ làm mượt của bộ phân tích trải quá rộng và bắt đầu tính độ cong của
    // tuyến thành nhiễu — xem ghi chú SMOOTH_WINDOW trong analysis.ts.
    const rmsFor = (preset: string): number => {
      const { activity } = generateActivity(
        syntheticRoute(),
        params({ noisePreset: preset, simplifyTolerance: 0 }),
        DEVICES.garminForerunner!,
      );
      return analyzeTrack(
        activity.points.map((p) => ({
          lat: p.lat,
          lon: p.lon,
          elevation: p.elevation,
          time: p.time,
        })),
      ).noise.horizontalRms;
    };

    const quiet = rmsFor('openSky');
    const middling = rmsFor('suburban');
    const loud = rmsFor('urbanCanyon');

    expect(middling).toBeGreaterThan(quiet);
    expect(loud).toBeGreaterThan(middling);
  });

  it('crossTrackRatio tăng theo mức đô thị hoá của preset', () => {
    // Đây là đại lượng phase 6 dùng để hiệu chỉnh NOISE_PRESETS từ file thật.
    const ratioFor = (preset: string): number => {
      const { activity } = generateActivity(
        syntheticRoute(),
        params({ noisePreset: preset, simplifyTolerance: 0 }),
        DEVICES.garminForerunner!,
      );
      return analyzeTrack(
        activity.points.map((p) => ({
          lat: p.lat,
          lon: p.lon,
          elevation: p.elevation,
          time: p.time,
        })),
      ).noise.crossTrackRatio;
    };

    expect(ratioFor('urbanCanyon')).toBeGreaterThan(ratioFor('openSky'));
  });

  it('biết trước đường thật thì đo RMS chính xác hơn ước lượng', () => {
    const route = syntheticRoute();
    const { activity } = generateActivity(
      route,
      params({ noisePreset: 'suburban', simplifyTolerance: 0 }),
      DEVICES.garminForerunner!,
    );
    const points = activity.points.map((p) => ({
      lat: p.lat,
      lon: p.lon,
      elevation: p.elevation,
      time: p.time,
    }));

    // Không truyền reference: phép ước lượng bằng làm mượt.
    const estimated = analyzeTrack(points).noise.horizontalRms;
    expect(estimated).toBeGreaterThan(0);
    // Truyền reference cùng độ dài thì hàm dùng nó thay vì ước lượng.
    const withReference = analyzeTrack(points, points).noise.horizontalRms;
    expect(withReference).toBe(0);
  });

  it('thinning tạo tương quan dương giữa mật độ điểm và độ cong', () => {
    // Tuyến phẳng: đồi trong tuyến mẫu nằm trùng vùng cua, chạy chậm lên dốc cũng
    // làm dày điểm ở đó và che mất tác động của thinning.
    const flat = syntheticRoute().map((p) => ({ ...p, elevation: 10 }));
    const toStats = (tolerance: number, seed: number) => {
      const { activity } = generateActivity(
        flat,
        // Tắt lớp quỹ đạo người: người chạy chậm lại ở cua nên chuỗi 1 Hz cũng
        // dày điểm ở cua — test này cô lập riêng tác động của thinning.
        params({ simplifyTolerance: tolerance, deviceKey: 'garminSmartRecording', disableHumanPath: true, seed }),
        DEVICES.garminSmartRecording!,
      );
      return analyzeTrack(
        activity.points.map((p) => ({
          lat: p.lat,
          lon: p.lon,
          elevation: p.elevation,
          time: p.time,
        })),
      );
    };

    // Chuỗi 1Hz thuần không thinning cho tương quan gần 0; có thinning thì dương.
    // Trung bình qua vài hạt giống: tương quan của một chuỗi nhiễu đơn lẻ dao
    // động quanh hiệu ứng thật của thinning, một hạt giống có thể đảo chiều.
    const seeds = [1, 2, 3, 7, 8, 4242];
    const mean = (tolerance: number): number =>
      seeds.reduce(
        (sum, seed) => sum + toStats(tolerance, seed).sampling.densityCurvatureCorrelation,
        0,
      ) / seeds.length;
    expect(mean(1.5)).toBeGreaterThan(mean(0));
  });

  it('đo được độ lệch chuẩn tốc độ và năng lượng phổ', () => {
    const { activity } = generateActivity(
      syntheticRoute(),
      params({ noisePreset: 'openSky' }),
      DEVICES.garminForerunner!,
    );
    const stats = analyzeTrack(
      activity.points.map((p) => ({
        lat: p.lat,
        lon: p.lon,
        elevation: p.elevation,
        time: p.time,
      })),
    );

    expect(stats.speed.meanSpeed).toBeGreaterThan(1);
    expect(stats.speed.coefficientOfVariation).toBeGreaterThan(0);
    expect(stats.speed.highFrequencyEnergy).toBeGreaterThanOrEqual(0);
    expect(stats.speed.highFrequencyEnergy).toBeLessThanOrEqual(1);
  });

  it('nhận ra khoảng dừng kể cả sau RDP thinning', () => {
    // Giữ hai điểm biên thôi là không đủ: RDP bỏ sạch phần giữa, hai biên cách
    // nhau đúng thời lượng dừng nên tốc độ giữa chúng vẫn trên ngưỡng đứng yên
    // và Strava không trừ được thời gian dừng.
    const { activity } = generateActivity(
      syntheticRoute(),
      params({ simulateStops: true, seed: 7 }),
      DEVICES.garminForerunner!,
    );
    const stats = analyzeTrack(
      activity.points.map((p) => ({
        lat: p.lat,
        lon: p.lon,
        elevation: p.elevation,
        time: p.time,
      })),
    );
    expect(stats.speed.stopCount).toBeGreaterThan(0);
    expect(stats.speed.totalStopTime).toBeGreaterThan(0);
  });

  it('chuỗi rỗng không gây lỗi', () => {
    const stats = analyzeTrack([]);
    expect(stats.sampling.pointCount).toBe(0);
    expect(Number.isFinite(stats.noise.horizontalRms)).toBe(true);
  });
});
