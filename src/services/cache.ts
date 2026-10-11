/**
 * Client cho cache file JSON trên đĩa, phục vụ qua dev server middleware.
 *
 * Trong môi trường không có dev server (script Node, test), lùi về cache trong
 * bộ nhớ để code gọi không phải phân nhánh.
 */

export interface CacheStore {
  get<T>(namespace: string, key: string): Promise<T | null>;
  set(namespace: string, key: string, value: unknown): Promise<void>;
}

export class MemoryCache implements CacheStore {
  private readonly store = new Map<string, unknown>();

  async get<T>(namespace: string, key: string): Promise<T | null> {
    const value = this.store.get(`${namespace}/${key}`);
    return value === undefined ? null : (value as T);
  }

  async set(namespace: string, key: string, value: unknown): Promise<void> {
    this.store.set(`${namespace}/${key}`, value);
  }
}

export class HttpCache implements CacheStore {
  constructor(
    private readonly endpoint = '/api/cache',
    private readonly fetchFn: typeof fetch = globalThis.fetch.bind(globalThis),
  ) {}

  async get<T>(namespace: string, key: string): Promise<T | null> {
    try {
      const response = await this.fetchFn(
        `${this.endpoint}?ns=${encodeURIComponent(namespace)}&key=${encodeURIComponent(key)}`,
      );
      if (!response.ok) return null;
      return (await response.json()) as T;
    } catch {
      // Cache hỏng không được làm hỏng luồng chính.
      return null;
    }
  }

  async set(namespace: string, key: string, value: unknown): Promise<void> {
    try {
      await this.fetchFn(
        `${this.endpoint}?ns=${encodeURIComponent(namespace)}&key=${encodeURIComponent(key)}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(value),
        },
      );
    } catch {
      // Ghi cache thất bại chỉ làm mất tối ưu, không phải lỗi nghiệp vụ.
    }
  }
}

/** Hash ngắn, ổn định, an toàn cho tên file. */
export function hashKey(input: string): string {
  // FNV-1a 32-bit, chạy hai vòng với hạt giống khác nhau để giảm va chạm.
  const fnv = (seed: number): number => {
    let h = seed;
    for (let i = 0; i < input.length; i += 1) {
      h ^= input.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  };
  return fnv(0x811c9dc5).toString(36) + fnv(0x7f4a7c15).toString(36);
}

/**
 * Phiên bản định dạng response route trong cache. Tăng khi response cần thêm
 * trường mới (v2: thêm `wayTypes`) để bản cũ thiếu trường không được dùng lại.
 */
const ROUTE_CACHE_VERSION = 2;

/**
 * Khoá cache cho một tuyến đường. Cache route không hết hạn vì mạng đường đổi
 * rất chậm.
 */
export function routeCacheKey(
  waypoints: readonly { lat: number; lon: number }[],
  mode: string,
  provider: string,
): string {
  const coords = waypoints.map((p) => `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`).join('|');
  return hashKey(`${provider}:v${ROUTE_CACHE_VERSION}:${mode}:${coords}`);
}

/**
 * Khoá cache cho một điểm elevation, làm tròn về lưới.
 *
 * Hai điểm cách nhau dưới kích thước lưới sẽ cho cùng một khoá — độ phân giải
 * DEM là 30m nên hỏi dày hơn không thêm thông tin thật.
 */
export function elevationGridKey(
  lat: number,
  lon: number,
  gridSize: number,
  dataset: string,
): string {
  const gLat = Math.round(lat / gridSize) * gridSize;
  const gLon = Math.round(lon / gridSize) * gridSize;
  return hashKey(`${dataset}:${gLat.toFixed(6)}:${gLon.toFixed(6)}`);
}
