import type { Bounds } from '../../core/loop-planner';
import type { ActivityMode, GeoPoint } from '../../core/types';
import type { ParkOutline } from '../../core/park-loop';

/**
 * Khu vực hành chính cấp tỉnh/thành, định danh bằng id relation OSM.
 */
export interface Region {
  id: number;
  name: string;
}

/** Một công viên, đã chuẩn hoá từ dữ liệu OSM. */
/**
 * Loại địa điểm chạy bộ/đạp xe. Hồ và sân vận động chạy vòng **phía ngoài**
 * (quanh bờ, quanh sân); công viên, vườn hoa, khu bảo tồn chạy **bên trong**.
 */
export type PlaceKind = 'park' | 'garden' | 'lake' | 'stadium' | 'nature';

export const PLACE_KIND_LABELS: Record<PlaceKind, string> = {
  park: 'Công viên',
  garden: 'Vườn hoa',
  lake: 'Hồ',
  stadium: 'Sân vận động',
  nature: 'Khu bảo tồn',
};

/** Chạy vòng phía ngoài địa điểm (quanh bờ hồ, quanh sân) thay vì bên trong. */
export function runsOutside(kind: PlaceKind): boolean {
  return kind === 'lake' || kind === 'stadium';
}

export interface Park {
  /** `w123`, `r456`, `n789` — loại phần tử OSM và id. */
  id: string;
  name: string;
  /** Loại địa điểm — quyết định chạy bên trong hay vòng phía ngoài. */
  kind: PlaceKind;
  /** Tên khác, tên cũ, tên thường gọi ("Hồ Gươm" cho "Hồ Hoàn Kiếm") — để tìm kiếm. */
  aliases?: string[];
  center: { lat: number; lon: number };
  /** Khung bao, khi công viên được vẽ thành vùng. Điểm đơn lẻ thì không có. */
  bounds?: Bounds;
  /** Diện tích khung bao, ha — để xếp công viên lớn lên trước. 0 nếu là điểm. */
  areaHa: number;
  /** Phường/quận theo thẻ địa chỉ OSM, nếu có — phân biệt các "Vườn hoa" trùng tên. */
  locality?: string;
  /** Có ở danh sách soạn tay (`src/data/locations.json`): hoạt động hợp, cự ly gợi ý. */
  suggested?: {
    modes: ActivityMode[];
    distanceKm?: number;
    difficulty: string;
    description: string;
  };
}

/**
 * Các máy chủ Overpass công cộng, thử lần lượt. Máy chủ công cộng hay quá
 * tải (504, 500, "server too busy") nên một máy chủ là không đủ.
 */
export const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
] as const;

export class OverpassError extends Error {}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface OverpassOptions {
  fetchImpl?: FetchLike;
  signal?: AbortSignal;
  /** Số vòng thử qua toàn bộ danh sách máy chủ. */
  rounds?: number;
  /** Thời gian chờ giữa hai vòng, ms; nhân đôi mỗi vòng. */
  backoffMs?: number;
  endpoints?: readonly string[];
}

const USER_AGENT = 'gpx-activity-generator/0.1 (personal use)';

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

/**
 * Gửi một truy vấn Overpass QL, thử lần lượt các máy chủ.
 *
 * Overpass báo quá tải theo nhiều kiểu: mã 429/5xx, hoặc **200 kèm trang
 * HTML lỗi** ("Dispatcher_Client::request_read_and_idx::timeout"). Chỉ nhận
 * kết quả khi thân là JSON hợp lệ có `elements`.
 */
export async function queryOverpass(query: string, options: OverpassOptions = {}): Promise<unknown> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const endpoints = options.endpoints ?? OVERPASS_ENDPOINTS;
  const rounds = options.rounds ?? 3;
  let backoff = options.backoffMs ?? 2000;
  // Lỗi gần nhất của từng máy chủ — báo đủ cả, không chỉ máy chủ cuối danh sách.
  const failures = new Map<string, string>();

  for (let round = 0; round < rounds; round += 1) {
    for (const endpoint of endpoints) {
      options.signal?.throwIfAborted();
      try {
        const response = await fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'User-Agent': USER_AGENT,
          },
          body: `data=${encodeURIComponent(query)}`,
          ...(options.signal ? { signal: options.signal } : {}),
        });
        const text = await response.text();
        if (response.status === 400) {
          const reason = text.replace(/<[^>]*>/g, '').match(/Error:[^\n]*/)?.[0]?.trim() ?? 'truy vấn sai cú pháp';
          throw new OverpassError(`Overpass từ chối truy vấn: ${reason}`);
        }
        if (!response.ok) {
          failures.set(endpoint, `trả mã ${response.status}`);
          continue;
        }
        let json: unknown;
        try {
          json = JSON.parse(text);
        } catch {
          failures.set(endpoint, 'quá tải (trả trang lỗi thay vì dữ liệu)');
          continue;
        }
        if (!json || typeof json !== 'object' || !Array.isArray((json as { elements?: unknown }).elements)) {
          failures.set(endpoint, 'trả dữ liệu không đúng dạng');
          continue;
        }
        return json;
      } catch (err) {
        if (options.signal?.aborted || err instanceof OverpassError) throw err;
        failures.set(endpoint, (err as Error).message);
      }
    }
    if (round < rounds - 1) {
      await sleep(backoff, options.signal);
      backoff *= 2;
    }
  }
  const detail = [...failures].map(([endpoint, reason]) => `${new URL(endpoint).host}: ${reason}`).join('; ');
  throw new OverpassError(`Không lấy được dữ liệu bản đồ OSM (${detail || 'không rõ'}). Thử lại sau ít phút.`);
}

/** Truy vấn các tỉnh/thành (admin_level 4) của Việt Nam. */
export function regionsQuery(): string {
  return (
    '[out:json][timeout:90];' +
    'area["ISO3166-1"="VN"]["admin_level"="2"]->.vn;' +
    'rel(area.vn)["boundary"="administrative"]["admin_level"="4"];' +
    'out tags;'
  );
}

/**
 * Truy vấn các địa điểm chạy bộ/đạp xe có tên trong một khu vực: công viên,
 * vườn hoa, hồ, sân vận động, khu bảo tồn. Điểm lấy toạ độ (`center`), vùng
 * lấy khung bao (`bb`) — Overpass không trả cả hai trong một lệnh `out`.
 *
 * Mặt nước bỏ sông, kênh, mương: chạy "quanh" một dòng sông dài hàng chục km
 * không phải một vòng.
 */
export function parksQuery(regionId: number): string {
  if (!Number.isSafeInteger(regionId) || regionId <= 0) {
    throw new OverpassError(`Mã khu vực không hợp lệ: ${regionId}`);
  }
  return (
    '[out:json][timeout:120];' +
    `rel(${regionId});map_to_area->.a;` +
    'node["leisure"~"^(park|garden)$"]["name"](area.a)->.n;.n out tags center;' +
    '(' +
    'way["leisure"~"^(park|garden|stadium|nature_reserve)$"]["name"](area.a);' +
    'rel["leisure"~"^(park|garden|stadium|nature_reserve)$"]["name"](area.a);' +
    'way["natural"="water"]["name"]["water"!~"^(river|canal|stream|ditch|drain|wastewater|moat)$"](area.a);' +
    'rel["natural"="water"]["name"]["water"!~"^(river|canal|stream|ditch|drain|wastewater|moat)$"](area.a);' +
    ');out tags bb;'
  );
}

interface RawElement {
  type?: string;
  id?: number;
  lat?: number;
  lon?: number;
  center?: { lat?: number; lon?: number };
  bounds?: { minlat?: number; minlon?: number; maxlat?: number; maxlon?: number };
  tags?: Record<string, string>;
}

function elementsOf(json: unknown): RawElement[] {
  const elements = (json as { elements?: unknown } | null)?.elements;
  return Array.isArray(elements) ? (elements as RawElement[]) : [];
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Tên hiển thị: ưu tiên tên tiếng Việt khi có. */
function displayName(tags: Record<string, string> | undefined): string | null {
  const name = tags?.['name:vi'] ?? tags?.name;
  return name && name.trim() ? name.trim() : null;
}

/** Bỏ tiền tố cấp hành chính để sắp xếp: "Thành phố Hà Nội" → "Hà Nội". */
export function regionSortKey(name: string): string {
  return name.replace(/^(Thành phố|Tỉnh)\s+/u, '');
}

export function parseRegions(json: unknown): Region[] {
  const out: Region[] = [];
  for (const e of elementsOf(json)) {
    // Với cấp tỉnh dùng `name` (tên chính thức đủ tiền tố "Tỉnh"/"Thành phố");
    // `name:vi` có tỉnh có tiền tố, có tỉnh không — danh sách trông lộn xộn.
    const name = e.tags?.name?.trim();
    if (e.type === 'relation' && finite(e.id) && name) out.push({ id: e.id, name });
  }
  const collator = new Intl.Collator('vi');
  return out.sort((a, b) => collator.compare(regionSortKey(a.name), regionSortKey(b.name)));
}

/** Khoảng cách xấp xỉ giữa hai toạ độ gần nhau, mét. */
function roughDistance(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const dLat = (a.lat - b.lat) * 111_320;
  const dLon = (a.lon - b.lon) * 111_320 * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot(dLat, dLon);
}

/**
 * Chuẩn hoá danh sách công viên.
 *
 * - Xếp theo diện tích giảm dần: công viên lớn (chỗ người ta thật sự chạy)
 *   lên đầu; điểm đơn lẻ và các phần tử gắn nhầm thẻ (công ty, nhà tù… — dữ
 *   liệu OSM có cả những thứ này) thường nhỏ hoặc không có vùng nên chìm xuống.
 * - Gộp trùng: cùng tên, tâm cách nhau dưới 500m (một công viên vừa có điểm
 *   vừa có vùng) thì giữ bản lớn hơn.
 */
export function parseParks(json: unknown): Park[] {
  const parks: Park[] = [];
  for (const e of elementsOf(json)) {
    const name = displayName(e.tags);
    if (!name || !finite(e.id)) continue;
    const prefix = e.type === 'node' ? 'n' : e.type === 'way' ? 'w' : e.type === 'relation' ? 'r' : null;
    if (!prefix) continue;
    const kind = placeKind(e.tags);
    if (!kind) continue;
    // OSM có khi gắn đoạn sông, kênh là mặt nước mà không ghi loại — loại theo tên.
    // Tên OSM có khi ở dạng tổ hợp (dấu tách khỏi chữ) — chuẩn hoá trước khi so.
    if (kind === 'lake' && NOT_A_LAKE.test(name.normalize('NFC'))) continue;
    const locality = localityOf(e.tags);
    const aliases = aliasesOf(e.tags);
    const extra = {
      kind,
      ...(locality ? { locality } : {}),
      ...(aliases.length > 0 ? { aliases } : {}),
    };

    const b = e.bounds;
    if (b && finite(b.minlat) && finite(b.minlon) && finite(b.maxlat) && finite(b.maxlon)) {
      const center = { lat: (b.minlat + b.maxlat) / 2, lon: (b.minlon + b.maxlon) / 2 };
      const height = (b.maxlat - b.minlat) * 111_320;
      const width = (b.maxlon - b.minlon) * 111_320 * Math.cos((center.lat * Math.PI) / 180);
      parks.push({
        id: `${prefix}${e.id}`,
        name,
        center,
        bounds: { south: b.minlat, west: b.minlon, north: b.maxlat, east: b.maxlon },
        areaHa: (height * width) / 10_000,
        ...extra,
      });
      continue;
    }
    const lat = e.center?.lat ?? e.lat;
    const lon = e.center?.lon ?? e.lon;
    if (finite(lat) && finite(lon)) {
      parks.push({ id: `${prefix}${e.id}`, name, center: { lat, lon }, areaHa: 0, ...extra });
    }
  }

  // Hồ chứa vùng núi quá lớn để chạy một vòng — bỏ khỏi danh sách.
  const runnable = parks.filter((p) => !(p.kind === 'lake' && p.areaHa > MAX_LAKE_HA));
  runnable.sort((a, b) => b.areaHa - a.areaHa);
  const kept: Park[] = [];
  for (const park of runnable) {
    const key = park.name.toLocaleLowerCase('vi');
    const same = kept.find(
      (k) =>
        k.kind === park.kind &&
        k.name.toLocaleLowerCase('vi') === key &&
        (roughDistance(k.center, park.center) < 500 || boundsNear(k.bounds, park.bounds)),
    );
    if (!same) {
      kept.push(park);
    } else if (same.bounds && park.bounds) {
      // Một công viên vẽ thành nhiều mảnh sát nhau (Yên Sở có hai mảnh):
      // gộp thành một mục, khung bao là hợp các mảnh.
      const b = {
        south: Math.min(same.bounds.south, park.bounds.south),
        west: Math.min(same.bounds.west, park.bounds.west),
        north: Math.max(same.bounds.north, park.bounds.north),
        east: Math.max(same.bounds.east, park.bounds.east),
      };
      same.bounds = b;
      same.center = { lat: (b.south + b.north) / 2, lon: (b.west + b.east) / 2 };
      same.areaHa += park.areaHa;
      if (!same.locality && park.locality) same.locality = park.locality;
    }
  }
  return kept.sort((a, b) => b.areaHa - a.areaHa);
}

/** Tên mặt nước mà thật ra là dòng chảy — không chạy "vòng quanh" được. */
const NOT_A_LAKE = /^(sông|kênh|mương|rạch|suối|ngòi)(\s|$)/i;

/**
 * Hồ lớn hơn mức này (theo khung bao) là hồ chứa vùng núi — Đồng Mô, Suối
 * Hai — không ai chạy một vòng quanh. Hồ Tây (~1.100ha khung bao, vòng 17km)
 * vẫn nằm trong giới hạn.
 */
const MAX_LAKE_HA = 1500;

/** Tên khác của địa điểm, từ các thẻ tên phụ (có thể nhiều tên cách bằng ";"). */
function aliasesOf(tags: Record<string, string> | undefined): string[] {
  const out = new Set<string>();
  for (const key of ['alt_name', 'old_name', 'short_name', 'loc_name', 'official_name', 'name:vi', 'name']) {
    for (const part of (tags?.[key] ?? '').split(';')) {
      const value = part.trim();
      if (value) out.add(value);
    }
  }
  // Tên hiển thị không cần lặp lại trong danh sách tên khác.
  out.delete(displayName(tags) ?? '');
  return [...out];
}

/** Loại địa điểm theo thẻ OSM; không thuộc loại nào thì `null`. */
function placeKind(tags: Record<string, string> | undefined): PlaceKind | null {
  switch (tags?.leisure) {
    case 'park':
      return 'park';
    case 'garden':
      return 'garden';
    case 'stadium':
      return 'stadium';
    case 'nature_reserve':
      return 'nature';
  }
  return tags?.natural === 'water' ? 'lake' : null;
}

/** Hai khung bao chạm nhau hoặc cách nhau dưới ~100m. */
function boundsNear(a: Bounds | undefined, b: Bounds | undefined): boolean {
  if (!a || !b) return false;
  const pad = 0.001; // ~100m
  return !(
    a.east + pad < b.west ||
    b.east + pad < a.west ||
    a.north + pad < b.south ||
    b.north + pad < a.south
  );
}

/** Phường/xã hoặc quận/huyện từ thẻ địa chỉ, theo thứ tự cụ thể dần. */
function localityOf(tags: Record<string, string> | undefined): string | undefined {
  const value = tags?.['addr:subdistrict'] ?? tags?.['addr:district'] ?? tags?.['addr:city'];
  return value?.trim() || undefined;
}

/** Id công viên vẽ thành vùng: `w123` (way) hoặc `r456` (relation). */
export const PARK_AREA_ID = /^[wr]\d{1,12}$/;

/**
 * Truy vấn ranh giới, mặt nước bên trong và cổng vào của một công viên. Cổng
 * là các nút trên ranh giới có thẻ `entrance` hoặc `barrier=gate`. Mặt nước
 * để tuyến ngẫu nhiên không đặt điểm giữa hồ (engine sẽ kéo tuyến ra bờ rồi
 * quay lại, thành nhánh cụt).
 */
export function parkOutlineQuery(id: string): string {
  if (!PARK_AREA_ID.test(id)) throw new OverpassError(`Mã công viên không hợp lệ: ${id}`);
  const num = id.slice(1);
  const selectWays =
    id[0] === 'w' ? `way(${num})->.p;.p out geom;.p->.o;` : `rel(${num})->.p;.p out geom;way(r.p:"outer")->.o;`;
  return (
    '[out:json][timeout:60];' +
    selectWays +
    '.p map_to_area->.a;' +
    '(way(area.a)["natural"="water"];relation(area.a)["natural"="water"];);out geom;' +
    '(node(w.o)["entrance"];node(w.o)["barrier"="gate"];);out;'
  );
}

interface GeomPoint {
  lat?: number;
  lon?: number;
}

const toPoint = (g: GeomPoint): GeoPoint | null =>
  finite(g.lat) && finite(g.lon) ? { lat: g.lat, lon: g.lon } : null;

const samePoint = (a: GeoPoint, b: GeoPoint): boolean =>
  Math.abs(a.lat - b.lat) < 1e-7 && Math.abs(a.lon - b.lon) < 1e-7;

/**
 * Ghép các đoạn viền ngoài của một multipolygon thành vòng: nối đoạn có đầu
 * trùng đuôi, đảo chiều khi cần. Trả về vòng dài nhất ghép được — công viên
 * nhiều mảnh rời thì chạy quanh mảnh lớn nhất.
 */
function assembleRing(segments: GeoPoint[][]): GeoPoint[] {
  return assembleRings(segments)[0] ?? [];
}

/** Mọi vòng ghép được từ các đoạn, dài nhất trước. */
function assembleRings(segments: GeoPoint[][]): GeoPoint[][] {
  const pool = segments.filter((s) => s.length >= 2).map((s) => [...s]);
  const rings: GeoPoint[][] = [];
  while (pool.length > 0) {
    const ring = pool.shift()!;
    let extended = true;
    while (extended && !samePoint(ring[0]!, ring[ring.length - 1]!)) {
      extended = false;
      for (let i = 0; i < pool.length; i += 1) {
        const seg = pool[i]!;
        const tail = ring[ring.length - 1]!;
        if (samePoint(seg[0]!, tail)) ring.push(...seg.slice(1));
        else if (samePoint(seg[seg.length - 1]!, tail)) ring.push(...seg.slice(0, -1).reverse());
        else continue;
        pool.splice(i, 1);
        extended = true;
        break;
      }
    }
    rings.push(ring);
  }
  return rings.sort((a, b) => b.length - a.length);
}

/**
 * Ranh giới, mặt nước và cổng từ phản hồi `parkOutlineQuery`.
 *
 * `id` (`w123`/`r456`) chỉ ra phần tử nào là chính địa điểm. Phải nhận theo
 * id chứ không theo thẻ: khi địa điểm chính là một hồ, nó cũng mang thẻ
 * `natural=water` như mặt nước bên trong công viên — phân theo thẻ thì ranh
 * giới của hồ bị coi là "mặt nước" và bỏ đi, không còn gì để chạy quanh.
 */
export function parseParkOutline(json: unknown, id?: string): ParkOutline | null {
  const elements = elementsOf(json) as (RawElement & {
    geometry?: GeomPoint[];
    members?: { type?: string; role?: string; geometry?: GeomPoint[] }[];
  })[];
  let ring: GeoPoint[] = [];
  const entrances: ParkOutline['entrances'] = [];
  const water: GeoPoint[][] = [];

  const isPlace = (e: RawElement): boolean =>
    id !== undefined && finite(e.id) && `${e.type === 'way' ? 'w' : e.type === 'relation' ? 'r' : '?'}${e.id}` === id;

  for (const e of elements) {
    if (e.tags?.natural === 'water' && !isPlace(e)) {
      if (e.type === 'way' && Array.isArray(e.geometry)) {
        const poly = e.geometry.map(toPoint).filter((p): p is GeoPoint => p !== null);
        if (poly.length >= 4) water.push(poly);
      } else if (e.type === 'relation' && Array.isArray(e.members)) {
        const outer = e.members
          .filter((m) => m.type === 'way' && m.role !== 'inner' && Array.isArray(m.geometry))
          .map((m) => m.geometry!.map(toPoint).filter((p): p is GeoPoint => p !== null));
        for (const poly of assembleRings(outer)) if (poly.length >= 4) water.push(poly);
      }
      continue;
    }
    if (e.type === 'way' && Array.isArray(e.geometry) && ring.length === 0) {
      ring = e.geometry.map(toPoint).filter((p): p is GeoPoint => p !== null);
    } else if (e.type === 'relation' && Array.isArray(e.members) && ring.length === 0) {
      const outer = e.members
        .filter((m) => m.type === 'way' && (m.role === 'outer' || m.role === '') && Array.isArray(m.geometry))
        .map((m) => m.geometry!.map(toPoint).filter((p): p is GeoPoint => p !== null));
      ring = assembleRing(outer);
    } else if (e.type === 'node' && finite(e.lat) && finite(e.lon)) {
      const main = e.tags?.entrance === 'main';
      entrances.push({ lat: e.lat, lon: e.lon, ...(main ? { main: true } : {}) });
    }
  }
  return ring.length >= 4 ? { ring, entrances, ...(water.length > 0 ? { water } : {}) } : null;
}
