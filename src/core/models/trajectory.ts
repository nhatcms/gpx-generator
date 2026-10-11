import type { RoutePoint } from '../types';
import { haversine, metersPerDegLon, METERS_PER_DEG_LAT } from '../geo';
import { indexAtDistance, valueAtDistance } from '../route';
import { createRng, type Rng } from './random';
import { fromPhysical, generateOUSeries } from './ornstein-uhlenbeck';

/**
 * Quỹ đạo người: cơ thể người đi qua đâu trên mặt đất.
 *
 * Tuyến routing là tim đường — một đường gấp khúc chạy giữa lòng đường, góc
 * cua nhọn, quay đầu là một mũi kim. Người thật không đi như vậy: họ đi trên
 * vỉa hè hoặc sát lề, vào cua theo cung tròn (người chạy cắt góc phía trong),
 * lắc ngang nhẹ, tránh xe máy đỗ trên vỉa hè, thỉnh thoảng sang đường. Nhiễu
 * GPS là lớp thứ hai, chồng lên lớp này — trước đây nó chồng thẳng lên tim
 * đường và chỉ che bớt được hình gấp khúc.
 */
export interface TrajectoryParams {
  /** Độ lệch chuẩn Gauss làm tròn góc cua, mét. Càng lớn cua càng rộng. */
  cornerSigma: number;
  /**
   * Bán kính quay nhỏ nhất của quỹ đạo, mét. Người đi phía trong khúc cua
   * phải bám sát tim đường hơn để không vẽ ra một góc gập.
   */
  minTurnRadius: number;
  /** Khoảng cách từ tim đường tới chỗ người đi, theo loại đường, mét. */
  sideOffset: Readonly<Record<string, number>>;
  /** Khoảng cách khi thiếu dữ liệu loại đường, mét. */
  defaultSideOffset: number;
  /**
   * `traffic`: luôn đi theo chiều lưu thông (xe đạp). `either`: chọn một bên
   * và thỉnh thoảng sang đường (đi bộ, chạy).
   */
  keepSide: 'traffic' | 'either';
  /** Số lần sang đường trung bình mỗi km, chỉ với `either`. */
  sideSwitchPerKm: number;
  /** Biên độ lắc ngang tự nhiên, mét. */
  weaveSd: number;
  /** Quãng tương quan của lắc ngang, mét. */
  weaveTau: number;
  /** Số lần né vật cản mỗi km, theo loại đường. */
  avoidPerKm: Readonly<Record<string, number>>;
  defaultAvoidPerKm: number;
  /** Biên độ né điển hình, mét. */
  avoidMagnitude: number;
}

export type TrafficSide = 'right' | 'left';

/** Điểm trên quỹ đạo người. `distance` đo dọc quỹ đạo, không dọc tim đường. */
export interface PathPoint extends RoutePoint {
  /** Vị trí tương ứng trên tim đường, mét. */
  centerDistance: number;
  /** Độ lệch có dấu khỏi tim đường, mét; dương là bên phải hướng đi. */
  lateral: number;
}

/**
 * Nửa cửa sổ xét độ cong khi chặn độ lệch phía trong, mét. Phải rộng hơn tầm
 * với của bước làm mượt độ lệch, nếu không bước làm mượt kéo độ lệch quanh
 * khúc cua trở lại vượt ngưỡng.
 */
const INNER_WINDOW_METERS = 8;

/** Giá trị lớn nhất của `values` trong cửa sổ ±`half` mét quanh mỗi điểm. */
function slidingMax(values: readonly number[], distances: readonly number[], half: number): number[] {
  const n = values.length;
  const out = new Array<number>(n);
  // Hàng đợi đơn điệu: O(n) bất kể cửa sổ rộng bao nhiêu.
  const queue: number[] = [];
  let head = 0;
  let right = 0;
  for (let i = 0; i < n; i += 1) {
    while (right < n && distances[right]! - distances[i]! <= half) {
      while (queue.length > head && values[queue[queue.length - 1]!]! <= values[right]!) queue.pop();
      queue.push(right);
      right += 1;
    }
    while (distances[i]! - distances[queue[head]!]! > half) head += 1;
    out[i] = values[queue[head]!]!;
  }
  return out;
}
/** Quãng chuyển độ lệch qua ranh giới hai loại đường, mét. */
const SIDE_BLEND_METERS = 10;
/** Bước lưới cho các quá trình ngẫu nhiên theo quãng đường, mét. */
const GRID_STEP = 1;
/** Làm mượt lần cuối để các nút gãy do kẹp không thành góc, mét. */
const FINAL_SIGMA = 1.5;
/** Bước chia dày quỹ đạo trước khi nới góc gắt, mét. */
const DENSE_STEP = 1;

/**
 * Chia dày một polyline phẳng sao cho không cạnh nào dài hơn `step`, kèm vị
 * trí của từng điểm mới trên polyline gốc (chỉ số cạnh và tham số t).
 */
function densifyIndices(
  xs: readonly number[],
  ys: readonly number[],
  step: number,
): { x: number[]; y: number[]; arc: number[]; index: number[]; t: number[] } {
  const x: number[] = [];
  const y: number[] = [];
  const arc: number[] = [];
  const index: number[] = [];
  const t: number[] = [];
  let travelled = 0;
  for (let i = 0; i < xs.length - 1; i += 1) {
    const dx = xs[i + 1]! - xs[i]!;
    const dy = ys[i + 1]! - ys[i]!;
    const length = Math.hypot(dx, dy);
    const pieces = Math.max(1, Math.ceil(length / step));
    for (let k = 0; k < pieces; k += 1) {
      const u = k / pieces;
      x.push(xs[i]! + dx * u);
      y.push(ys[i]! + dy * u);
      arc.push(travelled + length * u);
      index.push(i);
      t.push(u);
    }
    travelled += length;
  }
  const last = xs.length - 1;
  x.push(xs[last]!);
  y.push(ys[last]!);
  arc.push(travelled);
  index.push(last);
  t.push(0);
  return { x, y, arc, index, t };
}

/** Tra bảng theo loại đường; thiếu khoá hoặc thiếu dữ liệu thì dùng mặc định. */
function lookup(
  table: Readonly<Record<string, number>>,
  key: string | undefined,
  fallback: number,
): number {
  return key !== undefined && Object.hasOwn(table, key) ? table[key]! : fallback;
}

/**
 * Làm mượt Gauss theo quãng đường, hai đầu phản xạ lẻ (giữ nguyên điểm đầu,
 * điểm cuối và đường thẳng).
 */
function gaussianSmooth(
  values: readonly number[],
  distances: readonly number[],
  sigma: number,
): number[] {
  const n = values.length;
  if (sigma <= 0 || n < 3) return [...values];
  const reach = 3 * sigma;
  const inv = 1 / (2 * sigma * sigma);
  const d0 = distances[0]!;
  const dn = distances[n - 1]!;
  const out = new Array<number>(n);

  for (let i = 0; i < n; i += 1) {
    const di = distances[i]!;
    let sum = values[i]!;
    let weight = 1;
    // Lân cận hai phía; phần vượt qua đầu tuyến lấy ảnh phản xạ lẻ.
    for (let j = i - 1; j >= 0 && di - distances[j]! <= reach; j -= 1) {
      const w = Math.exp(-((di - distances[j]!) ** 2) * inv);
      sum += w * values[j]!;
      weight += w;
    }
    for (let j = i + 1; j < n && distances[j]! - di <= reach; j += 1) {
      const w = Math.exp(-((distances[j]! - di) ** 2) * inv);
      sum += w * values[j]!;
      weight += w;
    }
    for (let j = 1; j < n && di + distances[j]! - 2 * d0 <= reach; j += 1) {
      const dd = di + distances[j]! - 2 * d0;
      const w = Math.exp(-(dd * dd) * inv);
      sum += w * (2 * values[0]! - values[j]!);
      weight += w;
    }
    for (let j = n - 2; j >= 0 && 2 * dn - distances[j]! - di <= reach; j -= 1) {
      const dd = 2 * dn - distances[j]! - di;
      const w = Math.exp(-(dd * dd) * inv);
      sum += w * (2 * values[n - 1]! - values[j]!);
      weight += w;
    }
    out[i] = sum / weight;
  }
  return out;
}

/** Hướng đi (vector đơn vị) và độ cong có dấu (dương: rẽ trái) tại mỗi điểm. */
function tangentsAndCurvature(
  xs: readonly number[],
  ys: readonly number[],
): { tx: number[]; ty: number[]; curvature: number[] } {
  const n = xs.length;
  const tx = new Array<number>(n).fill(1);
  const ty = new Array<number>(n).fill(0);
  const theta = new Array<number>(n).fill(0);
  const arc = new Array<number>(n).fill(0);

  for (let i = 0; i < n; i += 1) {
    const a = Math.max(0, i - 1);
    const b = Math.min(n - 1, i + 1);
    const dx = xs[b]! - xs[a]!;
    const dy = ys[b]! - ys[a]!;
    const len = Math.hypot(dx, dy);
    if (len > 1e-9) {
      tx[i] = dx / len;
      ty[i] = dy / len;
    } else if (i > 0) {
      tx[i] = tx[i - 1]!;
      ty[i] = ty[i - 1]!;
    }
    theta[i] = Math.atan2(ty[i]!, tx[i]!);
    if (i > 0) {
      // Mở góc để hiệu hai góc liên tiếp không nhảy 2π.
      let delta = theta[i]! - theta[i - 1]!;
      while (delta > Math.PI) delta -= 2 * Math.PI;
      while (delta < -Math.PI) delta += 2 * Math.PI;
      theta[i] = theta[i - 1]! + delta;
      arc[i] = arc[i - 1]! + Math.hypot(xs[i]! - xs[i - 1]!, ys[i]! - ys[i - 1]!);
    }
  }

  const curvature = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i += 1) {
    const a = Math.max(0, i - 1);
    const b = Math.min(n - 1, i + 1);
    const ds = arc[b]! - arc[a]!;
    if (ds > 1e-6) curvature[i] = (theta[b]! - theta[a]!) / ds;
  }
  return { tx, ty, curvature };
}

/** Nửa cửa sổ nhận diện chỗ quay đầu, mét. */
const REVERSAL_WINDOW_METERS = 8;
/** Hướng đi đổi quá góc này trong cửa sổ thì coi là quay đầu. */
const REVERSAL_COS = Math.cos((150 * Math.PI) / 180);

/** Đánh dấu các điểm nằm trong vùng quay đầu (hướng đi gần như đảo ngược). */
function reversalZones(
  tx: readonly number[],
  ty: readonly number[],
  distances: readonly number[],
): boolean[] {
  const n = tx.length;
  const out = new Array<boolean>(n).fill(false);
  let a = 0;
  let b = 0;
  for (let i = 0; i < n; i += 1) {
    while (a < i && distances[i]! - distances[a]! > REVERSAL_WINDOW_METERS) a += 1;
    if (b < i) b = i;
    while (b < n - 1 && distances[b + 1]! - distances[i]! <= REVERSAL_WINDOW_METERS) b += 1;
    out[i] = tx[a]! * tx[b]! + ty[a]! * ty[b]! < REVERSAL_COS;
  }
  return out;
}

/**
 * Nới các chỗ quỹ đạo quay gắt hơn bán kính tối thiểu.
 *
 * Phép dời theo pháp tuyến không tạo ra cung ở chỗ hướng đi đảo ngược (quay
 * đầu trên tuyến đi–về): pháp tuyến lật trong một bước và quỹ đạo nhảy ngang
 * qua đường thành hai góc vuông. Làm mượt cục bộ — chỉ quanh chỗ quá gắt — vài
 * lượt cho tới khi không còn chỗ nào quay gắt hơn `minRadius`.
 */
function relaxSharpTurns(
  xs: readonly number[],
  ys: readonly number[],
  minRadius: number,
): [number[], number[]] {
  let x = [...xs];
  let y = [...ys];
  const n = x.length;
  if (n < 3 || minRadius <= 0) return [x, y];

  for (let pass = 0; pass < 16; pass += 1) {
    const arc = new Array<number>(n).fill(0);
    for (let i = 1; i < n; i += 1) arc[i] = arc[i - 1]! + Math.hypot(x[i]! - x[i - 1]!, y[i]! - y[i - 1]!);

    // Độ cong rời rạc tại mỗi điểm: góc đổi hướng chia nửa tổng hai cạnh kề.
    const sharp = new Array<number>(n).fill(0);
    let any = false;
    for (let i = 1; i < n - 1; i += 1) {
      const h1 = Math.atan2(y[i]! - y[i - 1]!, x[i]! - x[i - 1]!);
      const h2 = Math.atan2(y[i + 1]! - y[i]!, x[i + 1]! - x[i]!);
      let turn = Math.abs(h2 - h1);
      if (turn > Math.PI) turn = 2 * Math.PI - turn;
      const span = (arc[i + 1]! - arc[i - 1]!) / 2;
      if (span > 1e-6 && turn / span > 1 / minRadius) {
        sharp[i] = 1;
        any = true;
      }
    }
    if (!any) break;

    // Vùng ảnh hưởng: nới rộng quanh chỗ gắt rồi làm mượt mép để không tạo
    // bậc ở ranh giới vùng được làm mượt.
    const weight = gaussianSmooth(
      slidingMax(sharp, arc, 2 * minRadius),
      arc,
      minRadius,
    );
    const sx = gaussianSmooth(x, arc, minRadius);
    const sy = gaussianSmooth(y, arc, minRadius);
    x = x.map((v, i) => v + (sx[i]! - v) * Math.min(1, weight[i]! * 1.5));
    y = y.map((v, i) => v + (sy[i]! - v) * Math.min(1, weight[i]! * 1.5));
  }
  return [x, y];
}

/** Lấy mẫu một chuỗi trên lưới 1m tại các quãng đường cho trước. */
function sampleGrid(grid: readonly number[], d: number): number {
  const x = d / GRID_STEP;
  const i = Math.max(0, Math.min(grid.length - 1, Math.floor(x)));
  const j = Math.min(grid.length - 1, i + 1);
  const t = Math.max(0, Math.min(1, x - i));
  return grid[i]! + (grid[j]! - grid[i]!) * t;
}

/**
 * Dấu phía đi theo quãng đường: +1 bên phải, −1 bên trái.
 *
 * Người đi bộ/chạy chọn một bên rồi thỉnh thoảng sang đường, và sang **chéo**
 * qua một quãng 15–30m chứ không cắt vuông góc. Chỉ sang đường ở nơi đường đủ
 * rộng để việc đó có nghĩa.
 */
function sideSignGrid(
  length: number,
  magnitudeAt: (d: number) => number,
  params: TrajectoryParams,
  trafficSide: TrafficSide,
  rng: Rng,
): number[] {
  const cells = Math.ceil(length / GRID_STEP) + 1;
  const grid = new Array<number>(cells);
  const trafficSign = trafficSide === 'right' ? 1 : -1;

  if (params.keepSide === 'traffic' || params.sideSwitchPerKm <= 0) {
    grid.fill(trafficSign);
    return grid;
  }

  let sign = rng.next() < 0.5 ? 1 : -1;
  const meanGap = 1000 / params.sideSwitchPerKm;
  let nextSwitch = -Math.log(1 - rng.next()) * meanGap;
  let transition: { from: number; to: number; start: number; length: number } | null = null;

  for (let k = 0; k < cells; k += 1) {
    const d = k * GRID_STEP;
    if (!transition && d >= nextSwitch) {
      if (magnitudeAt(d) >= 2) {
        transition = { from: sign, to: -sign, start: d, length: 15 + 15 * rng.next() };
        sign = -sign;
      }
      nextSwitch = d + -Math.log(1 - rng.next()) * meanGap;
    }
    if (transition) {
      const t = (d - transition.start) / transition.length;
      if (t >= 1) {
        transition = null;
        grid[k] = sign;
      } else {
        grid[k] = transition.from + (transition.to - transition.from) * t;
      }
    } else {
      grid[k] = sign;
    }
  }
  return grid;
}

/**
 * Né vật cản: lệch ra 1–2,5m trong 8–25m rồi về lại, dạng cosin nâng.
 * Phần lớn né về phía lòng đường (xe máy đỗ sát nhà, hàng quán lấn vỉa hè).
 */
function avoidanceGrid(
  length: number,
  rateAt: (d: number) => number,
  sideAt: (d: number) => number,
  magnitude: number,
  rng: Rng,
): number[] {
  const cells = Math.ceil(length / GRID_STEP) + 1;
  const grid = new Array<number>(cells).fill(0);
  if (magnitude <= 0) return grid;

  for (let k = 0; k < cells; k += 1) {
    const d = k * GRID_STEP;
    const perMeter = rateAt(d) / 1000;
    if (perMeter <= 0 || rng.next() >= perMeter * GRID_STEP) continue;

    const amplitude = magnitude * (0.6 + 0.8 * rng.next());
    const span = 8 + 17 * rng.next();
    const towardRoad = rng.next() < 0.7;
    const direction = (towardRoad ? -1 : 1) * Math.sign(sideAt(d) || 1);
    const cellsSpan = Math.ceil(span / GRID_STEP);
    for (let m = 0; m <= cellsSpan && k + m < cells; m += 1) {
      const shape = 0.5 * (1 - Math.cos((2 * Math.PI * m) / cellsSpan));
      grid[k + m] = grid[k + m]! + direction * amplitude * shape;
    }
    k += cellsSpan;
  }
  return grid;
}

/**
 * Dựng quỹ đạo người từ tim đường.
 *
 * `center` nên đã chia đều (≤ 2m mỗi đoạn). Kết quả có quãng đường riêng đo
 * dọc quỹ đạo — thường dài hơn tim đường ở đoạn lắc và sang đường, ngắn hơn ở
 * khúc cua cắt góc.
 */
export function buildHumanPath(
  center: readonly RoutePoint[],
  params: TrajectoryParams,
  rng: Rng,
  trafficSide: TrafficSide = 'right',
): PathPoint[] {
  const n = center.length;
  if (n < 2) {
    return center.map((p) => ({ ...p, centerDistance: p.distance, lateral: 0 }));
  }

  // Luồng ngẫu nhiên riêng cho từng thành phần — thêm hay bớt một thành phần
  // không làm xáo trộn các thành phần khác.
  const stream = (): Rng => createRng(Math.floor(rng.next() * 4294967296));
  const sideRng = stream();
  const weaveRng = stream();
  const avoidRng = stream();

  // Hệ mét cục bộ quanh điểm đầu.
  const origin = center[0]!;
  const kx = metersPerDegLon(origin.lat);
  const ky = METERS_PER_DEG_LAT;
  const xs = center.map((p) => (p.lon - origin.lon) * kx);
  const ys = center.map((p) => (p.lat - origin.lat) * ky);
  const distances = center.map((p) => p.distance);
  const length = distances[n - 1]!;

  // 1. Bo cua: Gauss theo quãng đường. Đoạn thẳng giữ nguyên, góc thành cung
  //    nằm phía trong góc — người đi cắt góc.
  const sx = gaussianSmooth(xs, distances, params.cornerSigma);
  const sy = gaussianSmooth(ys, distances, params.cornerSigma);
  const { tx, ty, curvature } = tangentsAndCurvature(sx, sy);

  // 2. Độ lệch khỏi tim đường theo loại đường, chuyển dần qua ranh giới.
  const rawMagnitude = center.map((p) =>
    lookup(params.sideOffset, p.wayType, params.defaultSideOffset),
  );
  const magnitude = gaussianSmooth(rawMagnitude, distances, SIDE_BLEND_METERS);
  const magnitudeAt = (d: number): number => valueAtDistance(distances, magnitude, d);

  const sideGrid = sideSignGrid(length, magnitudeAt, params, trafficSide, sideRng);
  const sideAt = (d: number): number => sampleGrid(sideGrid, d);

  // 3. Lắc ngang tự nhiên: OU theo quãng đường.
  const gridCells = Math.ceil(length / GRID_STEP) + 1;
  const weaveGrid =
    params.weaveSd > 0
      ? generateOUSeries(gridCells, GRID_STEP, fromPhysical(params.weaveTau, params.weaveSd), weaveRng)
      : new Array<number>(gridCells).fill(0);

  // 4. Né vật cản.
  const rateAt = (d: number): number => {
    const wayType = center[indexAtDistance(distances, d)]?.wayType;
    return lookup(params.avoidPerKm, wayType, params.defaultAvoidPerKm);
  };
  const avoidGrid = avoidanceGrid(length, rateAt, sideAt, params.avoidMagnitude, avoidRng);

  // 5. Tổng độ lệch, chặn phía trong khúc cua rồi làm mượt chỗ bị chặn.
  //
  // Đường lệch phía trong một cung bán kính R, cách tim o mét, có bán kính
  // R − o: o tiến tới R là quỹ đạo gập thành mũi nhọn. Chặn o ≤ R − r_min, với
  // R lấy từ độ cong **lớn nhất trong cửa sổ** quanh điểm — độ cong tại riêng
  // từng điểm dao động, và bước làm mượt sau đó sẽ kéo độ lệch ở điểm lân cận
  // chưa bị chặn tràn vào khúc cua.
  const leftCurvature = slidingMax(
    curvature.map((k) => Math.max(0, k)),
    distances,
    INNER_WINDOW_METERS,
  );
  const rightCurvature = slidingMax(
    curvature.map((k) => Math.max(0, -k)),
    distances,
    INNER_WINDOW_METERS,
  );
  // Nới vùng quay đầu bằng đúng cửa sổ xét độ cong, nếu không điểm ngay trước
  // vùng vẫn "thấy" độ cong cực lớn ở mũi quay đầu và bị chặn sai.
  const reversal = slidingMax(
    reversalZones(tx, ty, distances).map((r) => (r ? 1 : 0)),
    distances,
    INNER_WINDOW_METERS,
  ).map((r) => r > 0);
  const lateralRaw = new Array<number>(n);
  for (let i = 0; i < n; i += 1) {
    const d = distances[i]!;
    let lateral =
      sideAt(d) * magnitude[i]! + sampleGrid(weaveGrid, d) + sampleGrid(avoidGrid, d);
    // Rẽ trái thì bên trái (lateral < 0) là phía trong, và ngược lại. Ở chỗ
    // quay đầu không có phía trong: người đi vòng qua phía ngoài, băng sang
    // bên kia đường — giữ nguyên độ lệch để hai chiều tách khỏi nhau.
    const inner = lateral < 0 ? leftCurvature[i]! : rightCurvature[i]!;
    if (inner > 0 && !reversal[i]) {
      const limit = Math.max(0, 1 / inner - params.minTurnRadius);
      if (Math.abs(lateral) > limit) lateral = Math.sign(lateral) * limit;
    }
    lateralRaw[i] = lateral;
  }
  const lateral = gaussianSmooth(lateralRaw, distances, 2);

  // 6. Dời theo pháp tuyến phải (ty, −tx).
  const px = new Array<number>(n);
  const py = new Array<number>(n);
  for (let i = 0; i < n; i += 1) {
    px[i] = sx[i]! + lateral[i]! * ty[i]!;
    py[i] = sy[i]! - lateral[i]! * tx[i]!;
  }

  // 7. Làm mượt lần cuối theo quãng đường của chính quỹ đạo, để chỗ nối giữa
  //    phần cung phía ngoài (điểm thưa ra) không thành đa giác.
  //
  //    Chia dày trước khi nới góc: chỗ quỹ đạo nhảy ngang qua đường ở mũi quay
  // đầu chỉ có hai điểm cách nhau cả bề rộng đường — quá thưa để nhận ra hai
  // góc vuông ở hai đầu.
  const dense = densifyIndices(px, py, DENSE_STEP);
  const centerElevations = center.map((c) => c.elevation ?? 0);
  const at = <T>(values: readonly T[], k: number): T => values[dense.index[k]!]!;
  const lerp = (values: readonly number[], k: number): number => {
    const i = dense.index[k]!;
    const j = Math.min(n - 1, i + 1);
    return values[i]! + (values[j]! - values[i]!) * dense.t[k]!;
  };
  const [fx, fy] = relaxSharpTurns(
    gaussianSmooth(dense.x, dense.arc, FINAL_SIGMA),
    gaussianSmooth(dense.y, dense.arc, FINAL_SIGMA),
    params.minTurnRadius,
  );

  const raw: PathPoint[] = fx.map((x, k) => {
    const p = at(center, k);
    const point: PathPoint = {
      lat: origin.lat + fy[k]! / ky,
      lon: origin.lon + x / kx,
      distance: 0,
      centerDistance: lerp(distances, k),
      lateral: lerp(lateral, k),
    };
    if (p.elevation !== undefined) point.elevation = lerp(centerElevations, k);
    if (p.surface !== undefined) point.surface = p.surface;
    if (p.wayType !== undefined) point.wayType = p.wayType;
    return point;
  });

  // 8. Quãng đường dọc quỹ đạo; bỏ điểm trùng (đoạn cua bị nén lại).
  const out: PathPoint[] = [raw[0]!];
  for (let i = 1; i < raw.length; i += 1) {
    const prev = out[out.length - 1]!;
    const step = haversine(prev, raw[i]!);
    if (step < 0.05 && i < raw.length - 1) continue;
    out.push({ ...raw[i]!, distance: prev.distance + step });
  }
  return out;
}

/**
 * Quãng đường trên quỹ đạo tương ứng với một vị trí trên tim đường — để đưa
 * các điểm dừng (lập theo giao lộ trên tim đường) sang quỹ đạo.
 */
export function pathDistanceAtCenter(path: readonly PathPoint[], centerDistance: number): number {
  // centerDistance tăng không giảm vì quỹ đạo dựng điểm-theo-điểm từ tim đường.
  const centers = path.map((p) => p.centerDistance);
  const along = path.map((p) => p.distance);
  return valueAtDistance(centers, along, centerDistance);
}
