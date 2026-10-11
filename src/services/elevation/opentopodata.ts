import type { GeoPoint, RoutePoint } from '../../core/types';
import { ElevationError, type ElevationProvider } from './types';
import { elevationGridKey, MemoryCache, type CacheStore } from '../cache';
import { RateLimiter, abortableSleep, abortError, isAbortError } from '../rate-limiter';

interface OpenTopoResponse {
  status: string;
  error?: string;
  results?: { elevation: number | null; location: { lat: number; lng: number } }[];
}

export interface OpenTopoOptions {
  baseUrl: string;
  dataset: string;
  fallbackDataset?: string;
  /** Public API giới hạn 100 điểm mỗi request. */
  batchSize?: number;
  /**
   * Khoảng cách tối thiểu giữa hai request, ms. Chỉ đặt khi cần bộ giới hạn
   * riêng (test); bỏ trống thì dùng bộ giới hạn chung của module.
   */
  batchDelayMs?: number;
  /** Bộ giới hạn tốc độ; mặc định là `OPENTOPO_RATE_LIMITER` dùng chung. */
  rateLimiter?: RateLimiter;
  /** Thời gian chờ trước lần thử lại đầu tiên khi gặp 429, ms. Nhân đôi mỗi lần. */
  retryBaseMs?: number;
  gridSize?: number;
  cache?: CacheStore;
  fetchFn?: typeof fetch;
}

/**
 * Bộ giới hạn chung cấp module: public API cho 1 request/giây **trên mỗi
 * client**, nên mọi provider trong cùng trang phải xếp chung một hàng. Mỗi
 * lần tìm đường tạo provider mới; nếu mỗi provider tự giới hạn thì hai lần
 * chạy chồng nhau vẫn bắn hai request trong cùng một giây.
 */
export const OPENTOPO_RATE_LIMITER = new RateLimiter(1100);

/** Số lần thử lại khi gặp 429. */
const MAX_RATE_LIMIT_RETRIES = 3;
/** Retry-After dài hơn mức này nghĩa là hết quota ngày, thử lại vô ích. */
const MAX_RETRY_AFTER_MS = 60_000;

interface GridCell {
  /** Điểm đại diện cho ô lưới — điểm đầu tiên rơi vào ô. */
  point: GeoPoint;
  /** Khoá cache theo dataset chính. */
  key: string;
  /** Khoá cache theo dataset dự phòng, nếu có. */
  fallbackKey: string | null;
  /** Mọi chỉ số đầu vào rơi vào ô này. */
  indices: number[];
}

export class OpenTopoDataProvider implements ElevationProvider {
  readonly name = 'opentopodata';
  readonly batchSize: number;

  private readonly baseUrl: string;
  private readonly dataset: string;
  private readonly fallbackDataset: string | undefined;
  private readonly limiter: RateLimiter;
  private readonly retryBaseMs: number;
  private readonly gridSize: number;
  private readonly cache: CacheStore;
  private readonly fetchFn: typeof fetch;

  constructor(options: OpenTopoOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, '');
    this.dataset = options.dataset;
    this.fallbackDataset = options.fallbackDataset;
    this.batchSize = options.batchSize ?? 100;
    this.limiter =
      options.rateLimiter ??
      (options.batchDelayMs !== undefined
        ? new RateLimiter(options.batchDelayMs)
        : OPENTOPO_RATE_LIMITER);
    this.retryBaseMs = options.retryBaseMs ?? 1100;
    this.gridSize = options.gridSize ?? 0.0005;
    this.cache = options.cache ?? new MemoryCache();
    this.fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
  }

  private async fetchBatch(
    points: readonly GeoPoint[],
    dataset: string,
    signal?: AbortSignal,
  ): Promise<number[]> {
    const locations = points.map((p) => `${p.lat},${p.lon}`).join('|');

    let response: Response;
    for (let attempt = 0; ; attempt += 1) {
      await this.limiter.acquire(signal);
      response = await this.fetchFn(`${this.baseUrl}/v1/${dataset}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ locations }),
        ...(signal ? { signal } : {}),
      });
      if (response.status !== 429) break;

      // 429 thường là vượt giới hạn theo giây (hai tab, hai lần chạy chồng
      // nhau) — chờ rồi thử lại. Chỉ khi thử lại vẫn hỏng, hoặc server bảo
      // chờ quá lâu, mới kết luận là hết quota ngày.
      const retryAfter = Number(response.headers?.get('Retry-After') ?? Number.NaN) * 1000;
      if (attempt >= MAX_RATE_LIMIT_RETRIES || retryAfter > MAX_RETRY_AFTER_MS) {
        throw new ElevationError(
          'Dịch vụ độ cao vẫn từ chối sau nhiều lần thử lại — nhiều khả năng đã hết hạn ' +
            'mức truy vấn trong ngày (API công cộng cho 1000 điểm/ngày). Thử lại vào ngày ' +
            'mai — kết quả đã hỏi đều nằm trong cache nên không mất.',
          'RateLimited',
        );
      }
      const backoff = this.retryBaseMs * 2 ** attempt;
      await abortableSleep(
        Number.isFinite(retryAfter) ? Math.max(backoff, retryAfter) : backoff,
        signal,
      );
    }

    if (!response.ok) {
      throw new ElevationError(
        `Dịch vụ độ cao trả lỗi HTTP ${response.status}.`,
        'HttpError',
      );
    }

    const data = (await response.json()) as OpenTopoResponse;
    if (data.status !== 'OK') {
      throw new ElevationError(
        `Dịch vụ độ cao báo lỗi: ${data.error ?? data.status}`,
        data.status,
      );
    }

    const results = data.results ?? [];
    if (results.length !== points.length) {
      throw new ElevationError(
        'Số điểm trả về không khớp số điểm đã hỏi.',
        'LengthMismatch',
      );
    }
    // elevation null nghĩa là DEM thiếu ô ở vị trí đó.
    return results.map((r) => r.elevation ?? Number.NaN);
  }

  /** Đọc cache cho một ô: dataset chính trước, rồi dataset dự phòng. */
  private async cachedValue(cell: GridCell): Promise<number | null> {
    const primary = await this.cache.get<number>('elevation', cell.key);
    if (primary !== null && Number.isFinite(primary)) return primary;
    if (cell.fallbackKey) {
      const fallback = await this.cache.get<number>('elevation', cell.fallbackKey);
      if (fallback !== null && Number.isFinite(fallback)) return fallback;
    }
    return null;
  }

  async lookup(points: GeoPoint[], signal?: AbortSignal): Promise<number[]> {
    if (signal?.aborted) throw abortError(signal);
    const out: number[] = new Array(points.length).fill(Number.NaN);

    // Gom điểm theo ô lưới trước khi gọi: các điểm cùng ô cho cùng một giá
    // trị DEM, hỏi từng điểm là đốt quota vô ích (tuyến đi–về trùng gần hết ô).
    const cells = new Map<string, GridCell>();
    for (let i = 0; i < points.length; i += 1) {
      const p = points[i]!;
      const key = elevationGridKey(p.lat, p.lon, this.gridSize, this.dataset);
      let cell = cells.get(key);
      if (!cell) {
        cell = {
          point: p,
          key,
          fallbackKey: this.fallbackDataset
            ? elevationGridKey(p.lat, p.lon, this.gridSize, this.fallbackDataset)
            : null,
          indices: [],
        };
        cells.set(key, cell);
      }
      cell.indices.push(i);
    }

    // Cache theo lưới: hai lần chạy cùng một tuyến dùng lại hoàn toàn.
    const all = [...cells.values()];
    const cached = await Promise.all(all.map((cell) => this.cachedValue(cell)));
    if (signal?.aborted) throw abortError(signal);

    const pending: GridCell[] = [];
    all.forEach((cell, k) => {
      const value = cached[k];
      if (value === null || value === undefined) {
        pending.push(cell);
      } else {
        for (const index of cell.indices) out[index] = value;
      }
    });

    for (let start = 0; start < pending.length; start += this.batchSize) {
      const batch = pending.slice(start, start + this.batchSize);
      const batchPoints = batch.map((cell) => cell.point);

      let dataset = this.dataset;
      let elevations: number[];
      try {
        elevations = await this.fetchBatch(batchPoints, dataset, signal);
      } catch (err) {
        // Ngoài vùng phủ của SRTM thì lùi về ASTER. Huỷ và hết quota thì không.
        if (
          this.fallbackDataset &&
          !isAbortError(err) &&
          err instanceof ElevationError &&
          err.code !== 'RateLimited'
        ) {
          dataset = this.fallbackDataset;
          elevations = await this.fetchBatch(batchPoints, dataset, signal);
        } else {
          throw err;
        }
      }

      // Kết quả dự phòng ghi dưới khoá của dataset dự phòng — ghi dưới khoá
      // chính sẽ trộn hai nguồn DEM khác nhau dưới cùng một tên.
      const usedFallback = dataset !== this.dataset;
      const writes: Promise<void>[] = [];
      for (let k = 0; k < batch.length; k += 1) {
        const cell = batch[k]!;
        const value = elevations[k]!;
        for (const index of cell.indices) out[index] = value;
        const key = usedFallback ? cell.fallbackKey : cell.key;
        if (key && Number.isFinite(value)) writes.push(this.cache.set('elevation', key, value));
      }
      await Promise.all(writes);
    }

    return out;
  }
}

/**
 * Lấy mẫu thưa dọc tuyến rồi nội suy cho các điểm giữa.
 *
 * Chiến lược tiết kiệm quota quan trọng vì giới hạn rất chặt: một tuyến 10km
 * lấy mẫu mỗi 50m cần 200 điểm, tức khoảng 5 tuyến mỗi ngày với quota public.
 * Độ phân giải DEM là 30m nên hỏi dày hơn 50m không thêm thông tin thật.
 */
export function selectSamplePoints(
  route: readonly RoutePoint[],
  spacingMeters: number,
): number[] {
  if (route.length === 0) return [];
  const indices: number[] = [0];
  let lastDistance = route[0]!.distance;

  for (let i = 1; i < route.length - 1; i += 1) {
    if (route[i]!.distance - lastDistance >= spacingMeters) {
      indices.push(i);
      lastDistance = route[i]!.distance;
    }
  }
  if (route.length > 1) indices.push(route.length - 1);
  return indices;
}

/** Nội suy tuyến tính độ cao cho mọi điểm từ các mẫu thưa. */
export function interpolateElevations(
  route: readonly RoutePoint[],
  sampleIndices: readonly number[],
  sampleElevations: readonly number[],
): number[] {
  const out: number[] = new Array(route.length).fill(0);
  if (sampleIndices.length === 0) return out;

  // Bỏ các mẫu DEM thiếu dữ liệu trước khi nội suy.
  const valid: { index: number; elevation: number }[] = [];
  for (let k = 0; k < sampleIndices.length; k += 1) {
    const elevation = sampleElevations[k];
    if (elevation !== undefined && Number.isFinite(elevation)) {
      valid.push({ index: sampleIndices[k]!, elevation });
    }
  }
  if (valid.length === 0) return out;

  let cursor = 0;
  for (let i = 0; i < route.length; i += 1) {
    while (cursor < valid.length - 2 && valid[cursor + 1]!.index < i) cursor += 1;

    const a = valid[cursor]!;
    const b = valid[cursor + 1] ?? a;

    if (i <= a.index) {
      out[i] = a.elevation;
    } else if (i >= b.index) {
      out[i] = b.elevation;
    } else {
      const span = route[b.index]!.distance - route[a.index]!.distance;
      const t = span > 0 ? (route[i]!.distance - route[a.index]!.distance) / span : 0;
      out[i] = a.elevation + (b.elevation - a.elevation) * t;
    }
  }
  return out;
}
