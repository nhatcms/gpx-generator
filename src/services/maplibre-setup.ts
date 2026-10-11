import { setWorkerUrl } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';

/**
 * Chỉ đường cho web worker của MapLibre.
 *
 * MapLibre 6 tự tìm worker cạnh file module của nó (`new URL(…, import.meta.url)`).
 * Vite gom thư viện vào `node_modules/.vite/deps/` khi chạy dev và vào một
 * chunk khác khi build — cạnh đó không có file worker, worker không tải được
 * ("Worker failed to load"), và **mọi lớp GeoJSON im lặng không vẽ**: tuyến đã
 * vẽ, vệt GPS, nét hoạt động trong thẻ xem trước. Nền raster và marker HTML
 * vẫn hiện nên lỗi rất dễ lọt.
 *
 * Import `?url` để Vite phục vụ đúng file khi dev và chép nó vào `dist/` khi build.
 * Phải chạy trước khi tạo bản đồ đầu tiên.
 */
setWorkerUrl(workerUrl);
