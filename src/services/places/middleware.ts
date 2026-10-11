import { readFile, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join, resolve } from 'node:path';
import type { Connect, Plugin } from 'vite';
import type { ParkOutline } from '../../core/park-loop';
import { writeFileAtomic } from '../cache-middleware';
import {
  PARK_AREA_ID,
  parkOutlineQuery,
  parksQuery,
  parseParkOutline,
  parseParks,
  queryOverpass,
  type OverpassOptions,
  type Park,
} from './overpass';

const CACHE_DIR = resolve(process.cwd(), '.cache', 'places');
/**
 * Công viên đổi chậm, còn Overpass công cộng chậm (10–20 giây) và hay quá
 * tải — cache lâu. Xoá `.cache` để lấy lại dữ liệu mới.
 */
const CACHE_TTL_MS = 30 * 24 * 3600 * 1000;

type CacheOptions = OverpassOptions & { cacheDir?: string; now?: number };

/** Cùng một truy vấn đang chạy thì các request sau chờ chung một lời gọi. */
const inFlight = new Map<string, Promise<unknown>>();

/**
 * Phản hồi thô của Overpass cho một truy vấn, qua cache trên đĩa.
 *
 * Cache lưu phản hồi thô, không lưu kết quả đã chuẩn hoá: sửa cách chuẩn hoá
 * (gộp trùng, xếp hạng) thì dữ liệu đã cache cũng hưởng ngay.
 */
async function cachedQuery(name: string, query: string, options: CacheOptions): Promise<unknown> {
  // `name` do server dựng từ id đã kiểm định dạng — tên file an toàn.
  const file = join(options.cacheDir ?? CACHE_DIR, `${name}.json`);
  try {
    const info = await stat(file);
    if ((options.now ?? Date.now()) - info.mtimeMs < CACHE_TTL_MS) {
      return JSON.parse(await readFile(file, 'utf8')) as unknown;
    }
  } catch {
    // Chưa có cache hoặc cache hỏng — tải mới.
  }

  const pending = inFlight.get(file);
  if (pending) return pending;
  const task = (async () => {
    const raw = await queryOverpass(query, options);
    await writeFileAtomic(file, JSON.stringify(raw));
    return raw;
  })();
  inFlight.set(file, task);
  try {
    return await task;
  } finally {
    inFlight.delete(file);
  }
}

export async function loadParks(regionId: number, options: CacheOptions = {}): Promise<Park[]> {
  // v2: thêm hồ, vườn hoa, sân vận động — bản cache cũ chỉ có công viên.
  return parseParks(await cachedQuery(`parks-raw-v2-${regionId}`, parksQuery(regionId), options));
}

/** Ranh giới và cổng của một công viên; `null` khi OSM không có vùng hợp lệ. */
export async function loadParkOutline(id: string, options: CacheOptions = {}): Promise<ParkOutline | null> {
  // v2: truy vấn có thêm mặt nước — bản cache cũ thiếu nên đổi tên file.
  return parseParkOutline(await cachedQuery(`park-raw-v2-${id}`, parkOutlineQuery(id), options), id);
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== 'GET') {
    send(res, 405, { error: 'Chỉ hỗ trợ GET.' });
    return;
  }
  // Chỉ nhận id OSM đúng định dạng — client không gửi được truy vấn Overpass tuỳ ý.
  const url = new URL(req.url ?? '', 'http://localhost');
  try {
    if (url.pathname === '/parks') {
      const region = url.searchParams.get('region') ?? '';
      if (!/^\d{1,12}$/.test(region)) {
        send(res, 400, { error: 'Cần tham số region là mã khu vực OSM.' });
        return;
      }
      send(res, 200, await loadParks(Number(region)));
      return;
    }
    if (url.pathname === '/park') {
      const id = url.searchParams.get('id') ?? '';
      if (!PARK_AREA_ID.test(id)) {
        send(res, 400, { error: 'Cần tham số id dạng w123 hoặc r456.' });
        return;
      }
      const outline = await loadParkOutline(id);
      if (!outline) {
        send(res, 404, { error: 'OSM không có ranh giới của địa điểm này.' });
        return;
      }
      send(res, 200, outline);
      return;
    }
    send(res, 404, { error: 'Không có endpoint này.' });
  } catch (err) {
    send(res, 502, { error: (err as Error).message });
  }
}

/**
 * Công viên theo khu vực và ranh giới từng công viên, lấy từ OpenStreetMap
 * qua Overpass.
 *
 * Chạy phía dev server (và `vite preview`) để thử lần lượt nhiều máy chủ
 * Overpass, gắn User-Agent, và cache ra đĩa — trình duyệt không làm được
 * cả ba.
 */
export function placesPlugin(): Plugin {
  const mount = (middlewares: Connect.Server): void => {
    middlewares.use('/api/places', (req, res) => {
      void handle(req, res);
    });
  };
  return {
    name: 'gpx-gen-places',
    configureServer(server) {
      mount(server.middlewares);
    },
    configurePreviewServer(server) {
      mount(server.middlewares);
    },
  };
}
