import type { GeoPoint, RoutePoint } from '../../core/types';
import { ElevationError, type ElevationProvider } from './types';
import { elevationGridKey, MemoryCache, type CacheStore } from '../cache';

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
  /** Độ trễ giữa các batch để tôn trọng rate limit, ms. */
  batchDelayMs?: number;
  gridSize?: number;
  cache?: CacheStore;
  fetchFn?: typeof fetch;
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export class OpenTopoDataProvider implements ElevationProvider {
  readonly name = 'opentopodata';
  readonly batchSize: number;

  private readonly baseUrl: string;
  private readonly dataset: string;
  private readonly fallbackDataset: string | undefined;
  private readonly batchDelayMs: number;
  private readonly gridSize: number;
  private readonly cache: CacheStore;
  private readonly fetchFn: typeof fetch;

  constructor(options: OpenTopoOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, '');
    this.dataset = options.dataset;
    this.fallbackDataset = options.fallbackDataset;
    this.batchSize = options.batchSize ?? 100;
    this.batchDelayMs = options.batchDelayMs ?? 1100;
    this.gridSize = options.gridSize ?? 0.0005;
    this.cache = options.cache ?? new MemoryCache();
    this.fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
  }

  private async fetchBatch(points: readonly GeoPoint[], dataset: string): Promise<number[]> {
    const locations = points.map((p) => `${p.lat},${p.lon}`).join('|');
    const response = await this.fetchFn(`${this.baseUrl}/v1/${dataset}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ locations }),
    });

    if (response.status === 429) {
      throw new ElevationError(
        'Đã hết hạn mức truy vấn độ cao trong ngày (API công cộng cho 1000 điểm/ngày). ' +
          'Thử lại vào ngày mai — kết quả đã hỏi đều nằm trong cache nên không mất.',
        'RateLimited',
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

  async lookup(points: GeoPoint[]): Promise<number[]> {
    const out: number[] = new Array(points.length).fill(Number.NaN);
    const pending: { index: number; point: GeoPoint; key: string }[] = [];

    // Cache theo lưới: hai lần chạy cùng một tuyến dùng lại hoàn toàn.
    for (let i = 0; i < points.length; i += 1) {
      const p = points[i]!;
      const key = elevationGridKey(p.lat, p.lon, this.gridSize, this.dataset);
      const cached = await this.cache.get<number>('elevation', key);
      if (cached !== null && Number.isFinite(cached)) {
        out[i] = cached;
      } else {
        pending.push({ index: i, point: p, key });
      }
    }

    for (let start = 0; start < pending.length; start += this.batchSize) {
      const batch = pending.slice(start, start + this.batchSize);

      let elevations: number[];
      try {
        elevations = await this.fetchBatch(
          batch.map((b) => b.point),
          this.dataset,
        );
      } catch (err) {
        // Ngoài vùng phủ của SRTM thì lùi về ASTER.
        if (this.fallbackDataset && err instanceof ElevationError && err.code !== 'RateLimited') {
          elevations = await this.fetchBatch(
            batch.map((b) => b.point),
            this.fallbackDataset,
          );
        } else {
          throw err;
        }
      }

      for (let k = 0; k < batch.length; k += 1) {
        const entry = batch[k]!;
        const value = elevations[k]!;
        out[entry.index] = value;
        if (Number.isFinite(value)) {
          await this.cache.set('elevation', entry.key, value);
        }
      }

      if (start + this.batchSize < pending.length && this.batchDelayMs > 0) {
        await sleep(this.batchDelayMs);
      }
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
