import type { GeoPoint, TrackPoint } from '../types';
import {
  bearing,
  destination,
  distanceToPolyline,
  distanceToPolylineRange,
  haversine,
  metersPerDegLon,
  METERS_PER_DEG_LAT,
} from '../geo';
import { createRng, type Rng } from './random';
import { fromPhysical, generateOUSeries } from './ornstein-uhlenbeck';

export interface GpsNoiseParams {
  /** Thời gian tương quan của trôi nền, giây. */
  correlationTime: number;
  /** Sai số RMS theo phương ngang, mét. */
  horizontalRms: number;
  /**
   * Sai số RMS theo phương đứng, mét, **sau khi thiết bị lọc**.
   *
   * Nhỏ hơn hẳn sai số đứng thô của GPS (thường 1,5–2 lần sai số ngang) vì
   * đồng hồ chạy bộ ghi độ cao từ khí áp kế đã hiệu chuẩn theo GPS, không ghi
   * độ cao GPS thô. Dùng con số thô ở đây sẽ làm elevation gain phóng đại
   * nhiều lần: đo trên tuyến quận 1 có gain DEM 40m, verticalRms 6 cho ra
   * 150–280m tuỳ cửa sổ làm mượt, trong khi 1,5 cho ra đúng tầm 40m.
   */
  verticalRms: number;
  /**
   * Tỉ lệ dị hướng: RMS ngang trục (vuông góc hướng đi) chia cho RMS dọc trục.
   * 1.0 là đẳng hướng. Phố càng hẹp và nhà càng cao thì càng lớn.
   */
  crossTrackRatio: number;
  /** Xác suất mỗi giây xảy ra một cú nảy đa đường. 0 là tắt. */
  multipathRate: number;
  /** Biên độ cú nảy, mét. */
  multipathMagnitude: number;
  /**
   * Ngưỡng kéo điểm về khi nhiễu đẩy ra quá xa đường gốc, mét. Hẻm hẹp cho
   * phép lệch xa hơn đường lớn vì đa đường thật sự đẩy điểm vào trong nhà.
   * Thiếu thì dùng DEFAULT_MAX_OFFSET.
   */
  maxOffset?: number;
}

export const NOISE_PRESETS: Record<string, GpsNoiseParams> = {
  /** Đường trống, trời quang, tầm nhìn vệ tinh tốt. */
  openSky: {
    correlationTime: 45, horizontalRms: 2.5, verticalRms: 1.0,
    crossTrackRatio: 1.1, multipathRate: 0, multipathMagnitude: 0,
  },
  /** Công viên, đường có cây thưa và nhà thấp. */
  park: {
    correlationTime: 40, horizontalRms: 3, verticalRms: 1.2,
    crossTrackRatio: 1.2, multipathRate: 0.002, multipathMagnitude: 5,
  },
  /** Đường phố có nhà 3–5 tầng hai bên. */
  suburban: {
    correlationTime: 35, horizontalRms: 4, verticalRms: 1.5,
    crossTrackRatio: 1.5, multipathRate: 0.008, multipathMagnitude: 8,
  },
  /** Phố hẹp, nhà cao tầng, đa đường mạnh. */
  urbanCanyon: {
    correlationTime: 25, horizontalRms: 8, verticalRms: 2.5,
    crossTrackRatio: 2.2, multipathRate: 0.025, multipathMagnitude: 15,
  },
  /** Dưới tán cây rậm. */
  forest: {
    correlationTime: 30, horizontalRms: 6, verticalRms: 2.0,
    crossTrackRatio: 1.3, multipathRate: 0.012, multipathMagnitude: 10,
  },
};

export const DEFAULT_NOISE_PRESET = 'suburban';

/** Nhiễu không được đẩy điểm ra khỏi mặt đường (tiêu chí chấp nhận số 4). */
export const DEFAULT_MAX_OFFSET = 12;

export function getNoisePreset(key: string): GpsNoiseParams {
  const preset = NOISE_PRESETS[key];
  if (!preset) {
    throw new Error(
      `Không có preset nhiễu "${key}". Các lựa chọn: ${Object.keys(NOISE_PRESETS).join(', ')}`,
    );
  }
  return preset;
}

/**
 * Trung bình trượt cửa sổ ngắn.
 *
 * Mô phỏng bộ lọc Kalman bên trong máy GPS thật: mọi thiết bị thương mại đều
 * lọc trước khi ghi, nên dữ liệu thật mượt hơn nhiễu thô. Cửa sổ phải ngắn
 * (3–5) để cú nảy đa đường còn giữ được nét đột ngột — cửa sổ dài sẽ bôi nó
 * thành một chỗ phình trơn.
 */
function movingAverage(series: readonly number[], window: number): number[] {
  const half = Math.floor(window / 2);
  const out: number[] = new Array(series.length);
  for (let i = 0; i < series.length; i += 1) {
    let sum = 0;
    let count = 0;
    for (let j = Math.max(0, i - half); j <= Math.min(series.length - 1, i + half); j += 1) {
      sum += series[j]!;
      count += 1;
    }
    out[i] = sum / count;
  }
  return out;
}

/**
 * Chuỗi cú nảy đa đường, đơn vị mét.
 *
 * Khi máy thu mất tầm nhìn trực tiếp tới một vệ tinh và chuyển sang bám tín
 * hiệu phản xạ, vị trí nhảy vài mét đến chục mét trong một hai giây rồi hồi
 * lại. Chuỗi OU thuần quá trơn để tạo ra điều này, và đó là thứ phân biệt file
 * chạy phố thật với file sinh bằng mô hình trơn.
 */
function generateMultipath(
  n: number,
  rateAt: (index: number) => number,
  magnitudeAt: (index: number) => number,
  rng: Rng,
): number[] {
  const out = new Array<number>(n).fill(0);

  for (let i = 0; i < n; i += 1) {
    const rate = rateAt(i);
    const magnitude = magnitudeAt(i);
    // Đoạn tắt đa đường không tiêu thụ số ngẫu nhiên, để tắt hẳn (rate 0) cho
    // kết quả trùng khít mô hình OU thuần.
    if (rate <= 0 || magnitude <= 0) continue;
    if (rng.next() >= rate) continue;

    // Biên độ lệch phải quanh `magnitude`: hầu hết cú nảy vừa phải, thỉnh
    // thoảng một cú lớn. Trung vị giữ ở khoảng `magnitude` để tham số preset
    // đọc được trực tiếp từ dữ liệu thật ở phase 6.
    const amplitude = magnitude * (0.7 + 0.6 * Math.abs(rng.gaussian()));
    const sign = rng.next() < 0.5 ? -1 : 1;
    const duration = 1 + Math.floor(rng.next() * 3); // 1–3 giây

    // Giữ nguyên biên độ trong suốt `duration` rồi mới tắt dần theo hàm mũ.
    // Tắt dần ngay từ giây đầu sẽ làm biên độ trung bình thấp hơn hẳn tham số.
    for (let k = 0; k < duration + 4 && i + k < n; k += 1) {
      const envelope = k < duration ? 1 : Math.exp(-(k - duration + 1));
      out[i + k] = out[i + k]! + sign * amplitude * envelope;
    }
  }
  return out;
}

/** Tốc độ mà từ đó bộ lọc máy thu để lọt trọn cú nảy đa đường, m/s. */
const FULL_DYNAMICS_SPEED = 3;
/** Phần cú nảy vẫn lọt qua khi đứng yên hay đi rất chậm. */
const MIN_DYNAMICS = 0.2;

/**
 * Hệ số để lọt cú nảy theo tốc độ tức thời (trước nhiễu) của từng điểm:
 * 1 từ tốc độ chạy trở lên, giảm tuyến tính khi chậm hơn, sàn MIN_DYNAMICS.
 */
function receiverDynamics(points: readonly TrackPoint[]): number[] {
  const n = points.length;
  const out = new Array<number>(n).fill(1);
  for (let i = 0; i < n; i += 1) {
    const a = points[Math.max(0, i - 1)]!;
    const b = points[Math.min(n - 1, i + 1)]!;
    const dt = (b.time.getTime() - a.time.getTime()) / 1000;
    const speed = dt > 0 ? haversine(a, b) / dt : 0;
    out[i] = Math.max(MIN_DYNAMICS, Math.min(1, speed / FULL_DYNAMICS_SPEED));
  }
  return out;
}

/** Vị trí dọc tuyến của từng trackpoint, để kẹp nhiễu theo cửa sổ. */
export interface AlongTrack {
  /** Quãng đường dọc tuyến của từng trackpoint, song song với `points`. */
  pointDistances: readonly number[];
  /** Quãng đường tích luỹ của từng điểm tuyến, song song với `originalRoute`. */
  routeDistances: readonly number[];
  /**
   * Ngưỡng kéo về riêng từng điểm, mét — lấy giá trị nhỏ hơn giữa ngưỡng này
   * và ngưỡng của môi trường. Dùng khi tuyến tham chiếu đã lệch khỏi tim
   * đường (quỹ đạo người trên vỉa hè) và nhiễu chỉ còn phần hành lang còn lại.
   */
  maxOffsets?: readonly number[];
}

/** Lề cửa sổ tìm đoạn tuyến lân cận khi kẹp, mét. */
const CLAMP_WINDOW_MARGIN = 50;

export interface NoiseResult {
  points: TrackPoint[];
  /** Số điểm bị kéo về vì vượt ngưỡng khoảng cách tới đường gốc. */
  clampedCount: number;
}

/**
 * Thêm nhiễu GPS có tương quan thời gian vào một chuỗi trackpoint.
 *
 * Thứ tự thao tác rất quan trọng: hàm này chạy **sau** khi chuỗi đã được snap
 * vào đường thật và đã lượng tử hoá về lưới giây chẵn. Nội suy sau khi thêm
 * nhiễu sẽ làm phẳng chính phần nhiễu vừa thêm.
 *
 * Nhiễu sinh trong hệ toạ độ gắn với hướng đi (dọc trục / ngang trục) rồi mới
 * xoay về hệ địa lý, vì trong phố nguyên nhân chi phối là đa đường — tín hiệu
 * dội khỏi mặt tường hai bên đường, nên sai số đẩy máy thu lệch ngang qua
 * đường nhiều hơn dọc theo đường.
 *
 * `params` có thể là một bộ tham số dùng chung cho cả chuỗi, hoặc một mảng
 * song song với `points` — mỗi điểm một môi trường. Dạng mảng là cách chế độ
 * tự động cho đường lớn thoáng ít nhiễu và hẻm nhỏ nhiễu mạnh trong cùng một
 * file. Biên độ đổi theo điểm nhưng quá trình OU bên dưới là một chuỗi liên
 * tục duy nhất, nên không có bước nhảy vị trí ở ranh giới hai đoạn đường.
 *
 * `maxOffsetMeters` truyền tường minh sẽ ghi đè `maxOffset` trong tham số.
 *
 * `alongTrack` cho biết vị trí dọc tuyến của từng trackpoint; có nó thì phép kẹp
 * chỉ xét đoạn tuyến lân cận thay vì quét cả tuyến.
 */
export function addGpsNoise(
  points: readonly TrackPoint[],
  params: GpsNoiseParams | readonly GpsNoiseParams[],
  rng: Rng,
  originalRoute: readonly GeoPoint[],
  maxOffsetMeters?: number,
  alongTrack?: AlongTrack,
): NoiseResult {
  const n = points.length;
  if (n === 0) return { points: [], clampedCount: 0 };

  const perPoint = Array.isArray(params) ? (params as readonly GpsNoiseParams[]) : null;
  if (perPoint && perPoint.length !== n) {
    throw new Error(
      `Tham số nhiễu theo điểm có ${perPoint.length} phần tử, chuỗi có ${n} điểm.`,
    );
  }
  const paramsAt = (i: number): GpsNoiseParams =>
    perPoint ? perPoint[i]! : (params as GpsNoiseParams);

  // Thời gian tương quan và nhiễu đứng lấy trung bình trên cả chuỗi: đổi hằng
  // số thời gian của OU giữa chừng không có nghĩa vật lý rõ ràng, còn biên độ
  // thì đổi được bằng cách nhân chuỗi OU đơn vị với độ lệch chuẩn cục bộ.
  let correlationTime = 0;
  let verticalRms = 0;
  for (let i = 0; i < n; i += 1) {
    correlationTime += paramsAt(i).correlationTime / n;
    verticalRms += paramsAt(i).verticalRms / n;
  }

  // Chia RMS cho hai trục sao cho sai số RMS theo phương ngang (bán kính) giữ
  // đúng horizontalRms: sd_along² + sd_cross² = horizontalRms², với
  // sd_cross = ratio·sd_along. Chia theo kiểu khác sẽ làm biên độ nhiễu thực tế
  // lệch khỏi tham số theo một hệ số phụ thuộc crossTrackRatio.
  const alongSdAt = (i: number): number => {
    const p = paramsAt(i);
    return p.horizontalRms / Math.sqrt(1 + p.crossTrackRatio ** 2);
  };
  const crossSdAt = (i: number): number => alongSdAt(i) * paramsAt(i).crossTrackRatio;

  // OU đơn vị (độ lệch chuẩn dừng 1) rồi nhân biên độ cục bộ. Quá trình OU
  // tuyến tính theo σ nên với tham số đồng nhất kết quả trùng với sinh thẳng
  // ở độ lệch chuẩn đó.
  //
  // Mỗi chuỗi rút từ một luồng ngẫu nhiên riêng. Rút nối tiếp từ một luồng
  // thì chuỗi sau bắt đầu ở chỗ chuỗi trước dừng — số điểm đổi một chút (vòng
  // hiệu chỉnh cắt bớt tuyến) là toàn bộ nhiễu đổi theo, quãng đường đo được
  // nhảy lung tung và vòng hiệu chỉnh không hội tụ. Luồng riêng thì phần đầu
  // mỗi chuỗi giữ nguyên khi n đổi.
  const streamRng = (): Rng => createRng(Math.floor(rng.next() * 4294967296));
  const alongRng = streamRng();
  const crossRng = streamRng();
  const verticalRng = streamRng();
  const bumpCrossRng = streamRng();
  const bumpAlongRng = streamRng();

  const unitParams = fromPhysical(correlationTime, 1);
  const along = generateOUSeries(n, 1, unitParams, alongRng).map((v, i) => v * alongSdAt(i));
  const cross = generateOUSeries(n, 1, unitParams, crossRng).map((v, i) => v * crossSdAt(i));
  // Nhiễu độ cao trôi chậm hơn nhiễu ngang; giữ đơn giản vì bộ lọc
  // Savitzky–Golay sẽ làm mượt phần lớn nó trước khi tới file.
  const vertical = generateOUSeries(
    n,
    1,
    fromPhysical(correlationTime * 2.5, verticalRms),
    verticalRng,
  );

  // Cú nảy chủ yếu lên thành phần ngang trục; phần dọc trục nhỏ hơn nhiều.
  //
  // Biên độ giảm khi di chuyển chậm: bộ lọc trong máy thu dùng mô hình động
  // lực — đi bộ, đứng nghỉ thì nó không tin một cú nhảy vài mét trong một
  // giây và nuốt gần hết. Giữ nguyên biên độ ở tốc độ đi bộ thì mỗi giờ hai
  // chục cú nảy cộng thêm 15–20% quãng đường đo được, điều mà file thật của
  // người đi bộ không có.
  const dynamics = receiverDynamics(points);
  const rateAt = (i: number): number => paramsAt(i).multipathRate;
  const bumpCross = generateMultipath(
    n,
    rateAt,
    (i) => paramsAt(i).multipathMagnitude * dynamics[i]!,
    bumpCrossRng,
  );
  const bumpAlong = generateMultipath(
    n,
    rateAt,
    (i) => (paramsAt(i).multipathMagnitude / paramsAt(i).crossTrackRatio) * dynamics[i]!,
    bumpAlongRng,
  );

  // Làm mượt **trôi nền**, rồi mới cộng cú nảy lên trên.
  //
  // Thứ tự này quan trọng: bộ lọc Kalman trong máy thu làm mượt nhiễu nền,
  // nhưng cú nảy đa đường là thứ lọt qua được bộ lọc đó — đó chính là lý do
  // ta thấy chúng trong file thật. Làm mượt sau khi cộng cú nảy sẽ bôi mất
  // nét đột ngột và giảm số sự kiện nhận ra được xuống còn một phần tư.
  const smoothAlong = movingAverage(along, 3).map((v, i) => v + bumpAlong[i]!);
  const smoothCross = movingAverage(cross, 3).map((v, i) => v + bumpCross[i]!);

  const out: TrackPoint[] = new Array(n);
  let clampedCount = 0;

  // Hướng đi tính trên đường gốc đã snap, không phải trên chuỗi đã nhiễu —
  // dùng chuỗi đã nhiễu thì hướng đi tự nó bị nhiễu và phép xoay mất ý nghĩa.
  let lastBearing = 0;

  for (let i = 0; i < n; i += 1) {
    const p = points[i]!;

    // Ở khoảng dừng người đứng yên nên bearing không xác định; giữ hướng của
    // điểm di chuyển cuối cùng trước đó thay vì sinh NaN.
    const nextPoint = points[i + 1];
    if (nextPoint) {
      const moved =
        Math.abs(nextPoint.lat - p.lat) > 1e-9 || Math.abs(nextPoint.lon - p.lon) > 1e-9;
      if (moved) lastBearing = bearing(p, nextPoint);
    }

    const dAlong = smoothAlong[i]!;
    const dCross = smoothCross[i]!;

    // Xoay (dọc, ngang) về (đông, bắc) theo hướng đi.
    const sin = Math.sin(lastBearing);
    const cos = Math.cos(lastBearing);
    const east = dAlong * sin + dCross * cos;
    const north = dAlong * cos - dCross * sin;

    const offsetDistance = Math.hypot(east, north);
    let moved: GeoPoint = p;
    if (offsetDistance > 0) {
      moved = destination(p, Math.atan2(east, north), offsetDistance);
    }

    // Ràng buộc biên độ: nhiễu không được đẩy điểm ra khỏi mặt đường.
    //
    // Điểm gốc `p` nằm trên tuyến, nên khoảng cách tới tuyến không vượt quá độ
    // dời: dời chưa tới ngưỡng thì khỏi đo. Phần lớn điểm rơi vào trường hợp
    // này, và phép đo là bước đắt nhất của cả chuỗi sinh.
    const baseLimit = maxOffsetMeters ?? paramsAt(i).maxOffset ?? DEFAULT_MAX_OFFSET;
    const pointLimit = alongTrack?.maxOffsets?.[i];
    const limit = pointLimit === undefined ? baseLimit : Math.min(baseLimit, pointLimit);
    let deviation = offsetDistance;
    if (offsetDistance > limit) {
      const d = alongTrack?.pointDistances[i];
      deviation =
        alongTrack && d !== undefined
          ? distanceToPolylineRange(
              moved,
              originalRoute,
              alongTrack.routeDistances,
              d - offsetDistance - CLAMP_WINDOW_MARGIN,
              d + offsetDistance + CLAMP_WINDOW_MARGIN,
            )
          : distanceToPolyline(moved, originalRoute);
    }
    if (deviation > limit) {
      clampedCount += 1;
      const scale = limit / deviation;
      const eastScaled = east * scale;
      const northScaled = north * scale;
      const scaledDistance = Math.hypot(eastScaled, northScaled);
      moved =
        scaledDistance > 0
          ? destination(p, Math.atan2(eastScaled, northScaled), scaledDistance)
          : p;
    }

    out[i] = { ...p, lat: moved.lat, lon: moved.lon, elevation: p.elevation + vertical[i]! };
  }

  return { points: out, clampedCount };
}

/**
 * Phân rã độ lệch giữa hai chuỗi thành thành phần dọc trục và ngang trục.
 *
 * Dùng cho test dị hướng ở phase 3 và cho công cụ phân tích file thật ở
 * phase 6 — cùng một phép đo, nên nó sống trong lõi thay vì lặp lại hai lần.
 */
export function decomposeOffsets(
  original: readonly GeoPoint[],
  noisy: readonly GeoPoint[],
): { along: number[]; cross: number[] } {
  const along: number[] = [];
  const cross: number[] = [];
  let lastBearing = 0;

  for (let i = 0; i < original.length && i < noisy.length; i += 1) {
    const o = original[i]!;
    const next = original[i + 1];
    if (next) {
      const moved = Math.abs(next.lat - o.lat) > 1e-9 || Math.abs(next.lon - o.lon) > 1e-9;
      if (moved) lastBearing = bearing(o, next);
    }

    const nd = noisy[i]!;
    const east = (nd.lon - o.lon) * metersPerDegLon(o.lat);
    const north = (nd.lat - o.lat) * METERS_PER_DEG_LAT;

    const sin = Math.sin(lastBearing);
    const cos = Math.cos(lastBearing);
    // Phép xoay ngược của phép xoay trong addGpsNoise.
    along.push(east * sin + north * cos);
    cross.push(east * cos - north * sin);
  }
  return { along, cross };
}
