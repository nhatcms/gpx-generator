import type { GeoPoint } from './types';
import { haversine, metersPerDegLon, METERS_PER_DEG_LAT } from './geo';
import type { Rng } from './models/random';

/**
 * Vòng chạy quanh một công viên.
 *
 * Người chạy trong công viên đi vào từ một cổng rồi chạy vòng theo lối đi
 * sát mép công viên, thường nhiều vòng. Hình học ở đây lấy ranh giới thật của
 * công viên (OSM), đặt các điểm trung gian dọc theo mép **lùi vào trong**
 * vài chục mét — để engine tìm đường bám vào lối đi trong công viên chứ không
 * bám ra phố bao quanh — rồi khép vòng về cổng xuất phát.
 *
 * Thuần hình học, không gọi dịch vụ — test được không cần mạng.
 */
export interface ParkOutline {
  /** Ranh giới ngoài, theo thứ tự quanh công viên. Có thể khép hoặc chưa. */
  ring: GeoPoint[];
  /** Cổng vào nằm trên ranh giới; `main` khi OSM đánh dấu cổng chính. */
  entrances: (GeoPoint & { main?: boolean })[];
  /** Mặt nước bên trong công viên (hồ, ao) — không đặt điểm tuyến vào đó. */
  water?: GeoPoint[][];
}

export interface ParkLoopPlan {
  /** Xuất phát, các điểm trung gian quanh công viên, về lại xuất phát. */
  waypoints: GeoPoint[];
  /** Kiểu tuyến đã dựng. */
  style: ParkLoopStyle;
  /** Chu vi ranh giới, mét. */
  perimeter: number;
  start: GeoPoint;
}

/**
 * Kiểu tuyến quanh công viên:
 * - `perimeter`: chạy dọc mép trong công viên.
 * - `mixed`: chỗ bám mép, chỗ cắt vào lối đi giữa công viên.
 * - `inner`: phần lớn đi qua các lối bên trong.
 */
export type ParkLoopStyle = 'perimeter' | 'mixed' | 'inner';

export interface ParkLoopOptions {
  /** Lùi điểm trung gian vào trong công viên bao nhiêu mét. */
  inset: number;
  /** Kiểu tuyến; bỏ trống thì hạt giống chọn ngẫu nhiên. */
  style?: ParkLoopStyle;
  /**
   * `inside` (mặc định): chạy bên trong địa điểm — công viên, vườn hoa.
   * `outside`: chạy vòng phía ngoài — quanh bờ hồ, quanh sân vận động. Điểm
   * lùi ra ngoài ranh giới và chỉ có kiểu bám mép (không cắt ngang hồ được).
   */
  side?: 'inside' | 'outside' | undefined;
  /** Khoảng cách mong muốn giữa hai điểm trung gian, mét. */
  spacing?: number;
  /** Điểm xuất phát người dùng đã chấm; gần công viên thì dùng nó thay cổng. */
  preferredStart?: GeoPoint | undefined;
}

/** Số điểm trung gian ít nhất/nhiều nhất — đủ ép vòng theo mép, không quá dày. */
const MIN_VIA = 5;
const MAX_VIA = 14;
/** Điểm người dùng chấm cách ranh giới quá mức này thì coi như không liên quan. */
const PREFERRED_START_REACH = 150;

interface Local {
  x: number;
  y: number;
}

function projector(origin: GeoPoint): {
  to: (p: GeoPoint) => Local;
  from: (p: Local) => GeoPoint;
} {
  const kx = metersPerDegLon(origin.lat);
  const ky = METERS_PER_DEG_LAT;
  return {
    to: (p) => ({ x: (p.lon - origin.lon) * kx, y: (p.lat - origin.lat) * ky }),
    from: (p) => ({ lat: origin.lat + p.y / ky, lon: origin.lon + p.x / kx }),
  };
}

/** Ranh giới khép kín, bỏ điểm trùng liên tiếp. */
function closedRing(ring: readonly GeoPoint[]): GeoPoint[] {
  const out: GeoPoint[] = [];
  for (const p of ring) {
    const last = out[out.length - 1];
    if (!last || haversine(last, p) > 0.5) out.push(p);
  }
  if (out.length >= 2 && haversine(out[0]!, out[out.length - 1]!) > 0.5) out.push(out[0]!);
  return out;
}

/** Diện tích có dấu (dương: ngược chiều kim đồng hồ) trong hệ mét cục bộ. */
function signedArea(points: readonly Local[]): number {
  let sum = 0;
  for (let i = 1; i < points.length; i += 1) {
    sum += points[i - 1]!.x * points[i]!.y - points[i]!.x * points[i - 1]!.y;
  }
  return sum / 2;
}

/** Rút kiểu tuyến: hỗn hợp hay gặp nhất, rồi bám mép, rồi đi trong. */
function pickStyle(rng: Rng): ParkLoopStyle {
  const u = rng.next();
  return u < 0.3 ? 'perimeter' : u < 0.75 ? 'mixed' : 'inner';
}

/** Bề sâu công viên theo pháp tuyến từ một điểm trên mép, mét (dừng ở 600m). */
function inwardReach(at: (depth: number) => Local, ring: readonly Local[]): number {
  let depth = 5;
  while (depth < 600 && insidePolygon(at(depth + 5), ring)) depth += 5;
  return depth;
}

/** Điểm có nằm trong đa giác không (tia ngang). */
export function insidePolygon(p: Local, polygon: readonly Local[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const a = polygon[i]!;
    const b = polygon[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

/** Vị trí (quãng đường dọc ranh giới) của điểm ranh giới gần `p` nhất. */
function nearestAlong(ring: readonly Local[], cumulative: readonly number[], p: Local): { along: number; distance: number } {
  let best = { along: 0, distance: Number.POSITIVE_INFINITY };
  for (let i = 1; i < ring.length; i += 1) {
    const a = ring[i - 1]!;
    const b = ring[i]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
    const d = Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y);
    if (d < best.distance) best = { along: cumulative[i - 1]! + Math.sqrt(len2) * t, distance: d };
  }
  return best;
}

/** Điểm trên ranh giới ở quãng đường `along` (vòng tròn theo chu vi), kèm hướng. */
function pointAlong(ring: readonly Local[], cumulative: readonly number[], along: number): { p: Local; tx: number; ty: number } {
  const perimeter = cumulative[cumulative.length - 1]!;
  const d = ((along % perimeter) + perimeter) % perimeter;
  for (let i = 1; i < ring.length; i += 1) {
    if (cumulative[i]! >= d) {
      const a = ring[i - 1]!;
      const b = ring[i]!;
      const len = cumulative[i]! - cumulative[i - 1]!;
      const t = len > 0 ? (d - cumulative[i - 1]!) / len : 0;
      return {
        p: { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t },
        tx: len > 0 ? (b.x - a.x) / len : 1,
        ty: len > 0 ? (b.y - a.y) / len : 0,
      };
    }
  }
  return { p: ring[0]!, tx: 1, ty: 0 };
}

/** Hình học ranh giới trong hệ mét cục bộ, dùng chung cho dựng vòng và bám mép. */
interface PreparedOutline {
  proj: ReturnType<typeof projector>;
  ring: Local[];
  cumulative: number[];
  perimeter: number;
  /** Dấu pháp tuyến "đi vào": vào trong ranh giới, hoặc ra ngoài khi chạy quanh bờ hồ. */
  inwardSign: number;
  /** Điểm dùng được: đúng phía ranh giới, không dưới nước. */
  usable: (p: Local) => boolean;
}

function prepareOutline(outline: ParkOutline, side: 'inside' | 'outside' | undefined): PreparedOutline | null {
  const ringGeo = closedRing(outline.ring);
  if (ringGeo.length < 4) return null;
  const proj = projector(ringGeo[0]!);
  const ring = ringGeo.map(proj.to);
  const cumulative = [0];
  for (let i = 1; i < ring.length; i += 1) {
    cumulative.push(cumulative[i - 1]! + Math.hypot(ring[i]!.x - ring[i - 1]!.x, ring[i]!.y - ring[i - 1]!.y));
  }
  // Pháp tuyến hướng vào trong: ranh giới ngược chiều kim đồng hồ thì phía
  // trong nằm bên trái hướng đi.
  const outside = side === 'outside';
  const inwardSign = (signedArea(ring) > 0 ? 1 : -1) * (outside ? -1 : 1);
  const water = (outline.water ?? []).map((poly) => closedRing(poly).map(proj.to));
  const inWater = (p: Local): boolean => water.some((poly) => insidePolygon(p, poly));
  const usable = (p: Local): boolean => insidePolygon(p, ring) !== outside && !inWater(p);
  return { proj, ring, cumulative, perimeter: cumulative[cumulative.length - 1]!, inwardSign, usable };
}

/**
 * Điểm cách mép `inset` mét về phía chạy (trong công viên / ngoài bờ hồ) tại
 * vị trí `along` dọc ranh giới. Chỗ hẹp hay rơi xuống nước thì lùi dần về mép.
 */
function edgePoint(o: PreparedOutline, along: number, inset: number): Local {
  const { p, tx, ty } = pointAlong(o.ring, o.cumulative, along);
  // Pháp tuyến trái của hướng đi dọc ranh giới là (−ty, tx).
  const nx = -ty * o.inwardSign;
  const ny = tx * o.inwardSign;
  let depth = inset;
  let candidate = { x: p.x + nx * depth, y: p.y + ny * depth };
  while (depth > 1 && !o.usable(candidate)) {
    depth /= 2;
    candidate = { x: p.x + nx * depth, y: p.y + ny * depth };
  }
  return candidate;
}

/** Điểm cuối tuyến cách ranh giới quá mức này thì không bám theo ranh giới, mét. */
const FOLLOW_REACH = 300;

export interface FollowOutlineOptions {
  /** Điểm cuối tuyến hiện tại. */
  from: GeoPoint;
  /** Hướng đang chạy ở điểm cuối, radian (phương vị) — chọn chiều đi tiếp. */
  heading: number;
  /** Quãng đường dọc ranh giới cần đi tiếp, mét. */
  length: number;
  side?: 'inside' | 'outside' | undefined;
  /** Cách mép bao nhiêu mét. */
  inset: number;
  /** Khoảng cách giữa hai điểm mới dọc ranh giới, mét. */
  spacing?: number;
}

/**
 * Đi tiếp dọc ranh giới (quanh bờ hồ, quanh mép công viên) từ điểm cuối
 * tuyến, đúng chiều đang chạy: waypoint mới đặt cách mép như lúc dựng vòng,
 * để engine bám đường ven hồ chứ không cắt ra phố phía trong.
 *
 * `from` không ở gần ranh giới thì trả `null` — tuyến không chạy quanh nơi này.
 */
export function followOutline(outline: ParkOutline, options: FollowOutlineOptions): GeoPoint[] | null {
  const o = prepareOutline(outline, options.side);
  if (!o || !(options.length > 0)) return null;
  const fromLocal = o.proj.to(options.from);
  const near = nearestAlong(o.ring, o.cumulative, fromLocal);
  if (near.distance > FOLLOW_REACH && !insidePolygon(fromLocal, o.ring)) return null;

  // Chiều dọc ranh giới cùng phía với hướng đang chạy.
  const { tx, ty } = pointAlong(o.ring, o.cumulative, near.along);
  const direction = tx * Math.sin(options.heading) + ty * Math.cos(options.heading) >= 0 ? 1 : -1;
  const count = Math.max(1, Math.round(options.length / (options.spacing ?? 250)));
  const via: GeoPoint[] = [];
  for (let k = 1; k <= count; k += 1) {
    const along = near.along + (direction * options.length * k) / count;
    via.push(o.proj.from(edgePoint(o, along, options.inset)));
  }
  return via;
}

/**
 * Dựng waypoint cho một vòng quanh công viên.
 *
 * Xuất phát: điểm người dùng đã chấm nếu nó ở sát công viên; không thì một
 * cổng (ưu tiên cổng chính; hạt giống chọn giữa các cổng còn lại); không có
 * cổng nào thì một điểm trên ranh giới do hạt giống chọn. Chiều chạy (thuận
 * hay ngược chiều kim đồng hồ) cũng do hạt giống — đổi hạt giống là ra vòng
 * khác.
 */
export function planParkLoop(outline: ParkOutline, options: ParkLoopOptions, rng: Rng): ParkLoopPlan {
  const prepared = prepareOutline(outline, options.side);
  if (!prepared) throw new Error('Ranh giới công viên không đủ điểm để dựng vòng.');
  const { proj, ring, cumulative, perimeter, inwardSign, usable } = prepared;
  const outside = options.side === 'outside';

  // Chọn điểm xuất phát.
  let start: GeoPoint;
  const preferred = options.preferredStart;
  const preferredLocal = preferred ? proj.to(preferred) : null;
  if (
    preferred &&
    preferredLocal &&
    (insidePolygon(preferredLocal, ring) ||
      nearestAlong(ring, cumulative, preferredLocal).distance <= PREFERRED_START_REACH)
  ) {
    start = preferred;
  } else if (outline.entrances.length > 0) {
    const main = outline.entrances.filter((e) => e.main);
    const pool = main.length > 0 ? main : outline.entrances;
    const pick = pool[Math.floor(rng.next() * pool.length)]!;
    start = { lat: pick.lat, lon: pick.lon };
  } else {
    const { p, tx, ty } = pointAlong(ring, cumulative, rng.next() * perimeter);
    // Chạy quanh hồ mà không có cổng: xuất phát ngoài bờ, không phải mép nước.
    start = proj.from(
      outside ? { x: p.x - ty * inwardSign * options.inset, y: p.y + tx * inwardSign * options.inset } : p,
    );
  }
  const direction = rng.next() < 0.5 ? 1 : -1;
  const style: ParkLoopStyle = outside ? 'perimeter' : options.style ?? pickStyle(rng);

  // Điểm trung gian đi lần lượt quanh công viên theo một chiều, bắt đầu từ
  // chỗ gần cổng nhất — thứ tự quanh mép giữ cho vòng không tự cắt chéo. Mỗi
  // điểm lấy một vị trí trên mép rồi đi vào trong theo pháp tuyến: sâu một
  // chút (bám mép) hay sâu nhiều (cắt qua lối giữa) tuỳ kiểu tuyến.
  const startAlong = nearestAlong(ring, cumulative, proj.to(start)).along;
  const spacing = options.spacing ?? (style === 'perimeter' ? 250 : 350);
  const [minVia, maxVia] = style === 'perimeter' ? [MIN_VIA, MAX_VIA] : [4, 10];
  const count = Math.max(minVia, Math.min(maxVia, Math.round(perimeter / spacing)));
  // Kiểu ngẫu nhiên: độ lùi mép và vị trí mỗi điểm cũng lệch đi một chút.
  const edgeInset = style === 'perimeter' && options.style === undefined
    ? options.inset * (0.6 + 0.8 * rng.next())
    : options.inset;
  const deepChance = style === 'perimeter' ? 0 : style === 'mixed' ? 0.5 : 0.85;
  const via: GeoPoint[] = [];
  for (let k = 1; k <= count; k += 1) {
    // Lùi nửa khoảng ở hai đầu để điểm đầu/cuối không dính sát cổng.
    const jitter = style === 'perimeter' ? 0 : (rng.next() - 0.5) * 0.6;
    const along = startAlong + (direction * (perimeter * (k - 0.5 + jitter))) / count;
    const { p, tx, ty } = pointAlong(ring, cumulative, along);
    // Pháp tuyến trái của hướng đi dọc ranh giới là (−ty, tx).
    const nx = -ty * inwardSign;
    const ny = tx * inwardSign;
    const at = (depth: number): Local => ({ x: p.x + nx * depth, y: p.y + ny * depth });

    let candidate: Local | null = null;
    if (rng.next() < deepChance) {
      // Đi sâu vào trong: một phần ngẫu nhiên của bề sâu công viên tại đó.
      const reach = inwardReach(at, ring);
      let depth = reach * (0.25 + 0.5 * rng.next());
      for (let tries = 0; tries < 4 && depth > edgeInset; tries += 1) {
        if (usable(at(depth))) {
          candidate = at(depth);
          break;
        }
        depth *= 0.6;
      }
    }
    if (!candidate) {
      // Bám mép. Công viên hẹp: lùi vào quá sâu thì rơi ra phía bên kia —
      // giảm dần. Rơi xuống nước thì cũng giảm dần về phía mép.
      let inset = edgeInset;
      candidate = at(inset);
      while (inset > 1 && !usable(candidate)) {
        inset /= 2;
        candidate = at(inset);
      }
    }
    via.push(proj.from(candidate));
  }

  return { waypoints: [start, ...via, start], perimeter, start, style };
}
