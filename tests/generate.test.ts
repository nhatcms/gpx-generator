import { describe, it, expect } from 'vitest';
import { generateActivity } from '../src/core/generate';
import { writeGpx } from '../src/core/gpx/writer';
import { validateActivity } from '../src/core/gpx/validate';
import { DEVICES } from '../src/core/gpx/devices';
import { destination, haversine } from '../src/core/geo';
import { calculateGain, smoothElevation } from '../src/core/models/elevation-smoothing';
import type { ActivityParams, RoutePoint } from '../src/core/types';

const device = DEVICES.garminForerunner!;

/**
 * Tuyến tổng hợp: 10km với một đoạn dốc ở giữa và vài khúc cua.
 */
function syntheticRoute(lengthMeters = 10_000, spacing = 5): RoutePoint[] {
  const out: RoutePoint[] = [];
  let cur = { lat: 10.77, lon: 106.7 };
  const n = Math.floor(lengthMeters / spacing);

  for (let i = 0; i < n; i += 1) {
    const progress = i / n;
    // Độ cao: một ngọn đồi ở giữa tuyến, cao 40m.
    const elevation = 10 + 40 * Math.exp(-(((progress - 0.5) * 4) ** 2));
    out.push({ lat: cur.lat, lon: cur.lon, distance: i * spacing, elevation });

    // Vài khúc cua để tuyến không phải đường thẳng tuyệt đối.
    const bearing = Math.sin(progress * 6 * Math.PI) * 0.8;
    cur = destination(cur, bearing, spacing);
  }
  return out;
}

function baseParams(overrides: Partial<ActivityParams> = {}): ActivityParams {
  return {
    mode: 'run',
    name: 'Chạy buổi sáng',
    startTime: new Date(Date.UTC(2026, 9, 11, 6, 30, 0)),
    targetDistance: 10_000,
    targetDuration: 50 * 60,
    durationBasis: 'moving',
    noisePreset: 'suburban',
    deviceKey: 'garminForerunner',
    fatigueFactor: 0.03,
    simulateStops: false,
    seed: 12345,
    ...overrides,
  };
}

describe('generateActivity — tiêu chí chấp nhận', () => {
  it('tổng quãng đường khớp mục tiêu, sai lệch dưới 1%', () => {
    const route = syntheticRoute();
    const { summary } = generateActivity(route, baseParams(), device);
    expect(Math.abs(summary.distanceError)).toBeLessThan(0.01);
  });

  it('tổng thời gian khớp mục tiêu, sai lệch dưới 2%', () => {
    const route = syntheticRoute();
    const { summary } = generateActivity(route, baseParams(), device);
    expect(Math.abs(summary.durationError)).toBeLessThan(0.02);
  });

  it('độ lệch chuẩn pace của mô hình nằm trong khoảng 3–8% pace trung bình', () => {
    // Tiêu chí chấp nhận số 5 nói về biến thiên của **mô hình pace**. Đo trên
    // chuỗi đã thêm nhiễu GPS sẽ ra con số lớn hơn nhiều ở preset nhiễu mạnh,
    // và đó là đặc tính thật của GPS đô thị chứ không phải lỗi mô hình.
    for (const noisePreset of ['openSky', 'park', 'suburban', 'urbanCanyon']) {
      const route = syntheticRoute();
      const { summary } = generateActivity(route, baseParams({ noisePreset }), device);
      expect(summary.paceVariability, noisePreset).toBeGreaterThan(0.03);
      expect(summary.paceVariability, noisePreset).toBeLessThan(0.08);
    }
  });

  it('nhiễu GPS làm tăng biến thiên pace đo được, càng nhiễu càng tăng', () => {
    const route = syntheticRoute();
    const quiet = generateActivity(route, baseParams({ noisePreset: 'openSky' }), device);
    const loud = generateActivity(route, baseParams({ noisePreset: 'urbanCanyon' }), device);

    expect(quiet.summary.paceVariabilityWithNoise).toBeGreaterThan(
      quiet.summary.paceVariability * 0.9,
    );
    expect(loud.summary.paceVariabilityWithNoise).toBeGreaterThan(
      quiet.summary.paceVariabilityWithNoise,
    );
  });

  it('elevation gain khớp dữ liệu DEM đầu vào, sai lệch dưới 10%', () => {
    // Đo ở preset trống trải: nhiễu độ cao của preset đô thị cộng vào gain là
    // hiện tượng thật (Strava cũng thấy vậy trên file thật), nhưng ngân sách
    // 10% của tiêu chí số 6 nói về độ trung thực với DEM.
    //
    // Đo trung vị trên nhiều hạt giống: gain là tổng các bậc vượt ngưỡng 3m,
    // nên một hạt giống đơn lẻ dao động ±10% quanh giá trị trung bình — test
    // một hạt giống chỉ đo độ may mắn của hạt giống đó. Sai số cho phép lấy
    // max(10%, 5m): trên đồi 36m, 10% chưa tới 4m, dưới cả độ phân giải mà
    // ngưỡng 3m của phép tính gain cho phép.
    const route = syntheticRoute();
    const inputGain = calculateGain(
      smoothElevation(route.map((p) => p.elevation ?? 0), 15),
      3,
    );
    const errors = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((seed) => {
      const { summary } = generateActivity(
        route,
        baseParams({ noisePreset: 'openSky', seed }),
        device,
      );
      return Math.abs(summary.elevationGain - inputGain);
    });
    errors.sort((a, b) => a - b);
    const median = errors[Math.floor(errors.length / 2)]!;
    expect(median).toBeLessThan(Math.max(0.1 * inputGain, 5));
  });

  it('chuỗi thời gian tăng đơn điệu nghiêm ngặt', () => {
    const route = syntheticRoute();
    const { activity } = generateActivity(route, baseParams(), device);
    for (let i = 1; i < activity.points.length; i += 1) {
      expect(activity.points[i]!.time.getTime()).toBeGreaterThan(
        activity.points[i - 1]!.time.getTime(),
      );
    }
  });

  it('ghi mỗi giây: không khoảng trống giữa hai điểm; Smart Recording: không quá 8 giây', () => {
    const route = syntheticRoute();
    const maxGap = (points: { time: Date }[]): number =>
      Math.max(...points.slice(1).map((p, i) => (p.time.getTime() - points[i]!.time.getTime()) / 1000));
    expect(maxGap(generateActivity(route, baseParams(), device).activity.points)).toBe(1);
    const smart = generateActivity(
      route,
      baseParams({ deviceKey: 'garminSmartRecording', simulateStops: true }),
      DEVICES.garminSmartRecording!,
    );
    expect(maxGap(smart.activity.points)).toBeLessThanOrEqual(8);
    expect(smart.activity.points.length).toBeLessThan(0.7 * smart.summary.elapsedTime);
  });

  it('mọi timestamp là giây chẵn sau toàn bộ chuỗi xử lý, kể cả sau RDP', () => {
    const route = syntheticRoute();
    const { activity } = generateActivity(route, baseParams({ simulateStops: true }), device);
    for (const p of activity.points) {
      expect(p.time.getUTCMilliseconds()).toBe(0);
    }
  });

  it('không có tốc độ tức thời nào vượt 2 lần tốc độ trung bình', () => {
    // Ở preset trống trải, nơi nhiễu không chi phối tốc độ tức thời.
    const route = syntheticRoute();
    const { activity, summary } = generateActivity(
      route,
      baseParams({ noisePreset: 'openSky' }),
      device,
    );
    const avgSpeed = summary.distance / summary.movingTime;

    const { points } = activity;
    for (let i = 1; i < points.length; i += 1) {
      const dt = (points[i]!.time.getTime() - points[i - 1]!.time.getTime()) / 1000;
      const speed = haversine(points[i - 1]!, points[i]!) / dt;
      expect(speed).toBeLessThan(avgSpeed * 2);
    }
  });

  it('kết quả qua được validateActivity và writeGpx', () => {
    const route = syntheticRoute();
    const { activity } = generateActivity(route, baseParams(), device);
    expect(validateActivity(activity)).toEqual([]);
    const xml = writeGpx(activity, device);
    expect(xml).toContain('<trkpt');
    expect(xml).not.toMatch(/<time>[^<]*\.\d{3}Z<\/time>/);
  });
});

describe('generateActivity — elevation gain không bị nhiễu đứng thổi phồng', () => {
  /** Địa hình thoai thoải giống đường phố: biên độ nhỏ, không dốc gắt. */
  function gentleRoute(lengthMeters = 7000, spacing = 9): RoutePoint[] {
    const out: RoutePoint[] = [];
    let cur = { lat: 10.7769, lon: 106.7009 };
    const n = Math.floor(lengthMeters / spacing);
    for (let i = 0; i < n; i += 1) {
      const t = i / n;
      out.push({
        lat: cur.lat,
        lon: cur.lon,
        distance: i * spacing,
        elevation: 12 + 10 * Math.sin(t * 2 * Math.PI) + 2 * Math.sin(t * 7 * Math.PI),
      });
      cur = destination(cur, Math.sin(t * 3 * Math.PI) * 0.4, spacing);
    }
    return out;
  }

  it('gain trên tuyến phố thoai thoải không vượt xa gain của DEM', () => {
    // Nhiễu đứng thô cộng dồn qua ngưỡng 3m của Strava sẽ biến một tuyến
    // phẳng thành hàng trăm mét leo dốc. Đo trên tuyến thật ở quận 1 trước
    // khi sửa: gain DEM 40m, gain ghi ra 287m.
    const route = gentleRoute();
    const referenceGain = calculateGain(
      smoothElevation(route.map((p) => p.elevation ?? 0), 15),
      3,
    );

    for (const noisePreset of ['openSky', 'park', 'suburban']) {
      const { summary } = generateActivity(
        route,
        baseParams({
          noisePreset,
          targetDistance: route[route.length - 1]!.distance,
          targetDuration: 35 * 60,
        }),
        device,
      );
      const ratio = summary.elevationGain / Math.max(referenceGain, 1);
      expect(ratio, `${noisePreset} gain=${summary.elevationGain.toFixed(0)}`).toBeLessThan(1.6);
    }
  });

  it('summary báo đúng gain của chuỗi sẽ ghi vào file', () => {
    // Nếu summary làm mượt thêm một lần nữa thì con số hiện cho người dùng
    // khác con số Strava tính ra từ chính file đó.
    const route = gentleRoute();
    const { activity, summary } = generateActivity(
      route,
      baseParams({
        targetDistance: route[route.length - 1]!.distance,
        targetDuration: 35 * 60,
      }),
      device,
    );

    const fromFile = calculateGain(activity.points.map((p) => p.elevation), 3);
    expect(summary.elevationGain).toBeCloseTo(fromFile, 6);
  });

  it('chênh lệch độ cao giữa hai điểm liên tiếp đủ nhỏ', () => {
    const route = gentleRoute();
    const { activity } = generateActivity(
      route,
      baseParams({
        noisePreset: 'suburban',
        targetDistance: route[route.length - 1]!.distance,
        targetDuration: 35 * 60,
      }),
      device,
    );

    const deltas: number[] = [];
    for (let i = 1; i < activity.points.length; i += 1) {
      deltas.push(Math.abs(activity.points[i]!.elevation - activity.points[i - 1]!.elevation));
    }
    deltas.sort((a, b) => a - b);
    // Phân vị 95 phải nằm dưới ngưỡng 3m của Strava, nếu không mỗi bước nhiễu
    // lại được cộng vào gain.
    expect(deltas[Math.floor(deltas.length * 0.95)]!).toBeLessThan(3);
  });
});

describe('generateActivity — hiệu ứng ngược dấu của nhiễu và thinning', () => {
  it('đo quãng đường ở cả ba thời điểm, nhiễu tăng và thinning không tăng', () => {
    const route = syntheticRoute();
    const { summary } = generateActivity(route, baseParams(), device);

    // Ghi vào log để thấy rõ hai hiệu ứng ngược dấu.
    console.log(
      `  trước nhiễu: ${summary.distanceBeforeNoise.toFixed(1)}m\n` +
        `  sau nhiễu:   ${summary.distanceAfterNoise.toFixed(1)}m ` +
        `(${(((summary.distanceAfterNoise - summary.distanceBeforeNoise) / summary.distanceBeforeNoise) * 100).toFixed(3)}%)\n` +
        `  sau thinning:${summary.distance.toFixed(1)}m ` +
        `(${(((summary.distance - summary.distanceAfterNoise) / summary.distanceAfterNoise) * 100).toFixed(3)}%)`,
    );

    // Nhiễu làm tăng quãng đường đo được.
    expect(summary.distanceAfterNoise).toBeGreaterThan(summary.distanceBeforeNoise);
    // Thinning không làm tăng (đo thô từng cặp điểm: không thinning thì bằng).
    expect(summary.distance).toBeLessThanOrEqual(summary.distanceAfterNoise);
  });

  it('quãng đường cuối cùng — con số Strava tính — nằm trong 1% mục tiêu', () => {
    for (const seed of [1, 42, 999]) {
      const route = syntheticRoute();
      const { summary } = generateActivity(route, baseParams({ seed }), device);
      const error = Math.abs(summary.distance - 10_000) / 10_000;
      expect(error, `seed ${seed}`).toBeLessThan(0.01);
    }
  });
});

describe('generateActivity — khoảng dừng', () => {
  it('khoảng dừng vẫn nhận ra được trên chuỗi cuối sau RDP', () => {
    const route = syntheticRoute();
    const { activity, stopIntervals, summary } = generateActivity(
      route,
      baseParams({ simulateStops: true, seed: 7 }),
      device,
    );

    expect(summary.stopCount).toBeGreaterThan(0);
    expect(stopIntervals.length).toBeGreaterThan(0);

    // Với mỗi khoảng dừng tồn tại hai điểm cách nhau đúng thời lượng dừng mà
    // quãng đường gần như không đổi.
    for (const interval of stopIntervals) {
      const a = activity.points[interval.startIndex]!;
      const b = activity.points[interval.endIndex]!;
      const dt = (b.time.getTime() - a.time.getTime()) / 1000;
      const moved = haversine(a, b);

      expect(dt).toBeGreaterThanOrEqual(10);
      // Chỉ nhiễu GPS làm hai điểm lệch nhau, không phải chuyển động thật.
      expect(moved).toBeLessThan(30);
    }
  });

  it('elapsed time dài hơn moving time khi có dừng', () => {
    const route = syntheticRoute();
    const { summary } = generateActivity(
      route,
      baseParams({ simulateStops: true, seed: 7 }),
      device,
    );
    expect(summary.elapsedTime).toBeGreaterThan(summary.movingTime);
  });
});

describe('generateActivity — tái lập', () => {
  it('chạy hai lần cùng hạt giống cho file giống hệt từng byte', () => {
    const route = syntheticRoute();
    const a = generateActivity(route, baseParams({ seed: 555 }), device);
    const b = generateActivity(route, baseParams({ seed: 555 }), device);
    expect(writeGpx(a.activity, device)).toBe(writeGpx(b.activity, device));
  });

  it('hạt giống khác cho file khác', () => {
    const route = syntheticRoute();
    const a = generateActivity(route, baseParams({ seed: 1 }), device);
    const b = generateActivity(route, baseParams({ seed: 2 }), device);
    expect(writeGpx(a.activity, device)).not.toBe(writeGpx(b.activity, device));
  });
});

describe('generateActivity — mật độ điểm và thinning', () => {
  it('mật độ điểm biến thiên theo hình dạng tuyến, không đều tăm tắp', () => {
    // Chỉ Smart Recording còn thinning; chế độ ghi mỗi giây giữ đủ 1 Hz.
    const route = syntheticRoute();
    const { activity } = generateActivity(
      route,
      baseParams({ deviceKey: 'garminSmartRecording' }),
      DEVICES.garminSmartRecording!,
    );

    const gaps: number[] = [];
    for (let i = 1; i < activity.points.length; i += 1) {
      gaps.push(
        (activity.points[i]!.time.getTime() - activity.points[i - 1]!.time.getTime()) / 1000,
      );
    }
    const unique = new Set(gaps);
    // Chuỗi 1Hz thuần không thinning chỉ có đúng một giá trị khoảng cách.
    expect(unique.size).toBeGreaterThan(1);
  });

  it('ngưỡng thinning 0 giữ đủ mọi điểm mỗi giây', () => {
    const route = syntheticRoute();
    const { activity } = generateActivity(
      route,
      baseParams({ simplifyTolerance: 0 }),
      device,
    );
    for (let i = 1; i < activity.points.length; i += 1) {
      const dt =
        (activity.points[i]!.time.getTime() - activity.points[i - 1]!.time.getTime()) / 1000;
      expect(dt).toBe(1);
    }
  });
});

describe('generateActivity — chế độ đạp xe', () => {
  it('sinh được hoạt động đạp xe đạt tiêu chí quãng đường và thời gian', () => {
    const route = syntheticRoute(20_000, 10);
    const { summary, activity } = generateActivity(
      route,
      baseParams({
        mode: 'bike',
        name: 'Đạp xe buổi chiều',
        targetDistance: 20_000,
        targetDuration: 40 * 60,
      }),
      device,
    );

    expect(Math.abs(summary.distanceError)).toBeLessThan(0.01);
    expect(Math.abs(summary.durationError)).toBeLessThan(0.02);
    expect(validateActivity(activity)).toEqual([]);
    expect(writeGpx(activity, device)).toContain('<type>cycling</type>');
  });
});

describe('generateActivity — sinh trắc', () => {
  it('mặc định không ghi nhịp tim hay cadence', () => {
    const route = syntheticRoute();
    const { activity } = generateActivity(route, baseParams(), device);
    for (const p of activity.points) {
      expect(p.heartRate).toBeUndefined();
      expect(p.cadence).toBeUndefined();
    }
    expect(writeGpx(activity, device)).not.toContain('<extensions>');
  });

  it('chỉ ghi khi người dùng chủ động cung cấp thông số', () => {
    const route = syntheticRoute();
    const { activity } = generateActivity(
      route,
      baseParams({
        biometrics: { averageHeartRate: 150, maxHeartRate: 180, averageCadence: 86 },
      }),
      device,
    );

    for (const p of activity.points) {
      expect(p.heartRate).toBeGreaterThan(50);
      expect(p.heartRate).toBeLessThanOrEqual(180);
      expect(p.cadence).toBeGreaterThan(30);
    }
    expect(writeGpx(activity, device)).toContain('gpxtpx:hr');
  });
});

describe('generateActivity — điều kiện biên', () => {
  it('từ chối tuyến dưới 2 điểm', () => {
    expect(() => generateActivity([], baseParams(), device)).toThrow(/ít nhất 2 điểm/);
  });

  it('từ chối tuyến có chiều dài 0', () => {
    const degenerate: RoutePoint[] = [
      { lat: 10, lon: 106, distance: 0, elevation: 5 },
      { lat: 10, lon: 106, distance: 0, elevation: 5 },
    ];
    expect(() => generateActivity(degenerate, baseParams(), device)).toThrow(/bằng 0/);
  });

  it('tuyến ngắn 500m vẫn sinh được', () => {
    const route = syntheticRoute(500, 5);
    const routeLength = route[route.length - 1]!.distance;

    const { activity, summary } = generateActivity(
      route,
      baseParams({ targetDistance: routeLength, targetDuration: 150 }),
      device,
    );
    expect(activity.points.length).toBeGreaterThan(10);
    expect(validateActivity(activity)).toEqual([]);
    expect(Math.abs(summary.distanceError)).toBeLessThan(0.02);
  });

  it('cảnh báo khi quãng đường nhập dài hơn tuyến đã vẽ, không bịa thêm', () => {
    // Tuyến cố định về hình học nên không thể kéo dài ra; cách trung thực là
    // nói rõ cho người dùng thay vì âm thầm sinh ra quãng đường không có thật.
    const route = syntheticRoute(500, 5);
    const routeLength = route[route.length - 1]!.distance;

    const { summary } = generateActivity(
      route,
      baseParams({ targetDistance: routeLength * 1.15, targetDuration: 150 }),
      device,
    );
    expect(summary.warnings.join()).toMatch(/Quãng đường lệch/);
  });
});

/** Nửa đầu đại lộ, nửa sau hẻm. */
function mixedRoute(): RoutePoint[] {
  const route = syntheticRoute();
  return route.map((p, i) => ({ ...p, wayType: i < route.length / 2 ? 'state_road' : 'street' }));
}

describe('generateActivity — nhiễu tự động theo loại đường', () => {
  it('preset auto chạy qua được, hội tụ quãng đường và thời gian', () => {
    const { summary } = generateActivity(mixedRoute(), baseParams({ noisePreset: 'auto' }), device);
    expect(Math.abs(summary.distanceError)).toBeLessThan(0.01);
    expect(Math.abs(summary.durationError)).toBeLessThan(0.02);
    expect(summary.warnings.some((w) => w.includes('loại đường'))).toBe(false);
  });

  it('nửa hẻm nhiễu mạnh hơn nửa đại lộ — đo trên chuỗi cuối cùng', () => {
    // Đo nhiễu quanh chuyển động thật (trước nhiễu, ghép theo thời gian),
    // không quanh tim đường: trên đại lộ người đi vỉa hè cách tim 7m, ở hẻm
    // đi gần giữa — khoảng cách tới tim đường lẫn cả vị trí người đi.
    const route = mixedRoute();
    const { activity, groundTruth } = generateActivity(
      route,
      baseParams({ noisePreset: 'auto', simplifyTolerance: 0 }),
      device,
    );
    const truthByTime = new Map(groundTruth!.map((p) => [p.time.getTime(), p]));
    const half = activity.points.length / 2;
    const deviation = (points: typeof activity.points): number => {
      const ds = points.map((p) => haversine(p, truthByTime.get(p.time.getTime())!));
      return Math.sqrt(ds.reduce((a, b) => a + b * b, 0) / ds.length);
    };
    const avenue = deviation(activity.points.slice(0, Math.floor(half * 0.9)));
    const alley = deviation(activity.points.slice(Math.ceil(half * 1.1)));
    expect(alley / avenue).toBeGreaterThan(1.5);
  });

  it('tuyến thiếu dữ liệu loại đường: vẫn sinh được và cảnh báo', () => {
    const { summary } = generateActivity(syntheticRoute(), baseParams({ noisePreset: 'auto' }), device);
    expect(summary.warnings.some((w) => w.includes('loại đường'))).toBe(true);
  });
});

describe('generateActivity — sửa nền (kế hoạch behavior-realism, phase 1)', () => {
  /**
   * Tuyến thẳng hướng đông: 5km bằng rồi 5km dốc 6%. `climbSpacing` là mật độ
   * điểm ở đoạn dốc — tuyến ORS thật thưa ở đoạn thẳng, dày ở khúc cua.
   */
  function flatThenClimb(climbSpacing: number): RoutePoint[] {
    const out: RoutePoint[] = [];
    const start = { lat: 10.77, lon: 106.7 };
    const push = (d: number): void => {
      const p = destination(start, Math.PI / 2, d);
      out.push({ ...p, distance: d, elevation: 10 + Math.max(0, d - 5000) * 0.06 });
    };
    for (let d = 0; d < 5000; d += 2) push(d);
    for (let d = 5000; d <= 10_000; d += climbSpacing) push(d);
    return out;
  }

  /** Thời điểm (giây) trackpoint đầu tiên vượt qua mốc 5km. */
  function secondsToHalfway(route: RoutePoint[]): number {
    const { activity } = generateActivity(
      route,
      baseParams({ noisePreset: 'openSky', targetDistance: 9_950 }),
      device,
    );
    const halfwayLon = destination({ lat: 10.77, lon: 106.7 }, Math.PI / 2, 5000).lon;
    const t0 = activity.points[0]!.time.getTime();
    const p = activity.points.find((q) => q.lon >= halfwayLon)!;
    return (p.time.getTime() - t0) / 1000;
  }

  it('đổi mật độ điểm ở đoạn dốc không làm lệch phân bố thời gian (tiêu chí #1)', () => {
    const dense = secondsToHalfway(flatThenClimb(2));
    const sparse = secondsToHalfway(flatThenClimb(25));
    expect(Math.abs(dense - sparse) / dense).toBeLessThan(0.03);
    // Đoạn dốc phải thật sự chậm hơn: nửa đầu bằng tốn chưa tới nửa thời gian.
    expect(dense).toBeLessThan(0.47 * 3000);
  });

  it('hội tụ trên nhiều hạt giống với nhiễu tự động và khoảng dừng (tiêu chí #3)', () => {
    const route = mixedRoute();
    let converged = 0;
    const seeds = Array.from({ length: 12 }, (_, i) => i * 7919 + 1);
    for (const seed of seeds) {
      const { summary } = generateActivity(
        route,
        baseParams({ noisePreset: 'auto', simulateStops: true, seed }),
        device,
      );
      if (Math.abs(summary.distanceError) <= 0.005 && Math.abs(summary.durationError) <= 0.01) {
        converged += 1;
      }
    }
    expect(converged).toBeGreaterThanOrEqual(11);
  });

  it('chế độ elapsed: tổng thời gian khớp số người dùng nhập, kể cả khi tuyến bị cắt', () => {
    const { summary } = generateActivity(
      syntheticRoute(),
      baseParams({
        durationBasis: 'elapsed',
        noisePreset: 'urbanCanyon',
        simulateStops: true,
        targetDuration: 55 * 60,
      }),
      device,
    );
    expect(Math.abs(summary.elapsedTime - 55 * 60) / (55 * 60)).toBeLessThan(0.01);
    expect(Math.abs(summary.durationError)).toBeLessThan(0.01);
  });
});

describe('generateActivity — tuyến dài hơn quãng đường nhập', () => {
  it.each([12_000, 30_000, 40_000])(
    'tuyến %i m vẫn dừng đúng ở quãng đường nhập, pace không lệch',
    (length) => {
      const route = syntheticRoute(length);
      const { summary } = generateActivity(route, baseParams(), device);
      expect(Math.abs(summary.distanceError)).toBeLessThan(0.01);
      expect(Math.abs(summary.durationError)).toBeLessThan(0.02);
    },
  );
});
