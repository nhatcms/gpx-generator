/**
 * Gọi API thật với một tuyến ngắn ở TP.HCM và in kết quả.
 *
 * Tách khỏi `npm test` có chủ đích: CI không được phụ thuộc mạng, và script
 * này tiêu quota elevation thật.
 *
 * Cần ORS_API_KEY: lệnh npm đọc .env.local qua `tsx --env-file-if-exists`
 * (Node ≥ 20.19 / 22.9). Biến môi trường đặt sẵn được ưu tiên hơn file:
 *
 *   npm run smoke:services
 *   ORS_API_KEY=... npm run smoke:services
 */
import { loadConfig } from '../src/services/config';
import { OrsProvider } from '../src/services/routing/openrouteservice';
import { toRoutePoints } from '../src/services/routing';
import { OpenTopoDataProvider } from '../src/services/elevation/opentopodata';
import { attachElevation } from '../src/services/elevation';

const config = loadConfig();

console.log('Cấu hình:');
console.log(`  Routing:   openrouteservice @ ${config.orsUrl}`);
console.log(`  API key:   ${config.orsApiKey ? 'có' : 'THIẾU — đặt ORS_API_KEY trong .env.local'}`);
console.log(`  Elevation: ${config.elevationUrl} (${config.elevationDataset})`);
console.log('');

if (!config.orsApiKey) {
  console.error(
    'Thiếu ORS_API_KEY. Dán khoá vào ORS_API_KEY trong .env.local (xem .env.example) ' +
      'hoặc chạy: ORS_API_KEY=<khoá> npm run smoke:services',
  );
  process.exit(1);
}

const routing = new OrsProvider({ baseUrl: config.orsUrl, apiKey: config.orsApiKey });

console.log('Kiểm tra sức khoẻ dịch vụ routing...');
const healthy = await routing.healthCheck();
console.log(`  ${healthy ? 'OK' : 'KHÔNG PHẢN HỒI'}`);
if (!healthy) {
  console.error('Dịch vụ routing không phản hồi. Kiểm tra mạng hoặc ORS_API_URL.');
  process.exit(1);
}

// Một vòng quanh quận 1, TP.HCM.
const waypoints = [
  { lat: 10.7769, lon: 106.7009 },
  { lat: 10.7812, lon: 106.6996 },
  { lat: 10.7826, lon: 106.6956 },
];

console.log('\nTìm đường (profile foot-walking)...');
const route = await routing.route({ waypoints, mode: 'run' });
console.log(`  Provider:    ${route.provider}`);
if (route.warning) console.log(`  Cảnh báo:    ${route.warning}`);
console.log(`  Số điểm:     ${route.geometry.length}`);
console.log(`  Quãng đường: ${(route.distance / 1000).toFixed(2)} km`);

if (route.surfaces) {
  const counts = new Map<string, number>();
  for (const s of route.surfaces) {
    const key = s ?? '(không có dữ liệu)';
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  console.log('  Mặt đường:');
  for (const [surface, count] of [...counts.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`    ${surface}: ${count} điểm`);
  }
} else {
  console.log('  Mặt đường:   response không kèm extras.surface');
}

const routePoints = toRoutePoints(route);

console.log('\nLấy độ cao (lấy mẫu thưa mỗi 50m để tiết kiệm quota)...');
const elevation = new OpenTopoDataProvider({
  baseUrl: config.elevationUrl,
  dataset: config.elevationDataset,
  fallbackDataset: config.elevationFallbackDataset,
});

const withElevation = await attachElevation(
  routePoints,
  elevation,
  config.elevationSampleSpacing,
);

const elevations = withElevation
  .map((p) => p.elevation)
  .filter((e): e is number => e !== undefined && Number.isFinite(e));

if (elevations.length === 0) {
  console.error('  Không nhận được độ cao nào.');
  process.exit(1);
}

console.log(`  Điểm có độ cao: ${elevations.length}/${withElevation.length}`);
console.log(`  Min: ${Math.min(...elevations).toFixed(1)}m, Max: ${Math.max(...elevations).toFixed(1)}m`);

console.log('\nTất cả dịch vụ hoạt động.');
