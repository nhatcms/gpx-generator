/**
 * Cấu hình dịch vụ ngoài. Đổi nhà cung cấp bằng biến môi trường, không sửa
 * code gọi — đó là lý do tồn tại của lớp adapter.
 */

type EnvRecord = Record<string, string | undefined>;

function readEnv(): EnvRecord {
  // import.meta.env trong trình duyệt, process.env trong script Node.
  const viteEnv = (import.meta as unknown as { env?: EnvRecord }).env;
  if (viteEnv) return viteEnv;
  return (globalThis as unknown as { process?: { env: EnvRecord } }).process?.env ?? {};
}

const env = readEnv();

function str(key: string, fallback: string): string {
  const value = env[key];
  return value === undefined || value === '' ? fallback : value;
}

export interface ServiceConfig {
  /** Gốc URL của OpenRouteService. */
  orsUrl: string;
  /**
   * API key ORS. Chỉ có giá trị trong script Node — trình duyệt luôn để
   * trống vì dev server proxy gắn khoá, khoá không vào bundle client.
   */
  orsApiKey: string;
  elevationUrl: string;
  elevationDataset: string;
  elevationFallbackDataset: string;
  /**
   * Kiểu bản đồ vector (URL style MapLibre). Giá trị `raster` thì dùng ảnh nền
   * `tileUrl` như cũ.
   */
  mapStyleUrl: string;
  /** Ảnh nền raster, chỉ dùng khi `mapStyleUrl` là `raster`. */
  tileUrl: string;
  /** Khoảng cách lấy mẫu elevation dọc đường, mét. */
  elevationSampleSpacing: number;
  /** Kích thước lưới làm tròn khoá cache elevation, độ. */
  elevationGridSize: number;
}

/**
 * Trong trình duyệt mọi lời gọi đi qua proxy của dev server để tránh CORS và
 * giấu API key; trong script Node thì gọi thẳng vì không có proxy.
 */
const inBrowser = typeof globalThis === 'object' && 'document' in globalThis;

export function loadConfig(): ServiceConfig {
  return {
    orsUrl: inBrowser
      ? '/api/routing/ors'
      : str('ORS_API_URL', 'https://api.openrouteservice.org'),
    orsApiKey: inBrowser ? '' : str('ORS_API_KEY', ''),
    elevationUrl: inBrowser
      ? '/api/elevation'
      : str('VITE_ELEVATION_URL', 'https://api.opentopodata.org'),
    elevationDataset: str('VITE_ELEVATION_DATASET', 'srtm30m'),
    elevationFallbackDataset: str('VITE_ELEVATION_FALLBACK_DATASET', 'aster30m'),
    // Mặc định ảnh nền OSM raster (`tileUrl`). Có thể đổi sang kiểu vector, vd.
    // OpenFreeMap: https://tiles.openfreemap.org/styles/liberty (miễn phí, không cần key).
    mapStyleUrl: str('VITE_MAP_STYLE_URL', 'raster'),
    // OSM tile chính thức: miễn phí, không cần API key. (CARTO Positron từng
    // dùng ở đây đã đổi chính sách, giờ bắt buộc API key kể cả free tier.)
    tileUrl: str(
      'VITE_TILE_URL',
      'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    ),
    elevationSampleSpacing: 50,
    // 0,0005 độ ≈ 50m, khớp với độ phân giải DEM 30m.
    elevationGridSize: 0.0005,
  };
}
