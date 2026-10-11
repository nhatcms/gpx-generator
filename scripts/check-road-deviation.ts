/**
 * Kiểm tra tiêu chí chấp nhận số 4 bằng số liệu thay vì bằng mắt:
 * không điểm nào lệch khỏi đường bộ gần nhất quá 15 mét.
 *
 *   npm run check:deviation -- file.gpx
 *
 * ORS_API_KEY đọc từ .env.local (qua `tsx --env-file-if-exists`) hoặc từ
 * biến môi trường đặt sẵn.
 *
 * Dùng dịch vụ Snap của OpenRouteService để tìm điểm gần nhất trên mạng
 * đường. Toàn bộ điểm mẫu đi trong một request duy nhất.
 */
import { readFile } from 'node:fs/promises';
import { parseGpx } from '../src/core/gpx/parse';
import { haversine } from '../src/core/geo';
import { loadConfig } from '../src/services/config';

const [path] = process.argv.slice(2);
if (!path) {
  console.error('Sử dụng: npm run check:deviation -- <file.gpx>');
  process.exit(1);
}

const LIMIT_METERS = 15;
const SAMPLE_COUNT = 150;
// Bán kính tìm kiếm của snap: rộng hơn ngưỡng nhiều để đo được cả điểm hỏng.
const SNAP_RADIUS_METERS = 300;

const config = loadConfig();
if (!config.orsApiKey) {
  console.error(
    'Thiếu ORS_API_KEY. Dán khoá vào ORS_API_KEY trong .env.local (xem .env.example) ' +
      'hoặc chạy: ORS_API_KEY=<khoá> npm run check:deviation -- <file.gpx>',
  );
  process.exit(1);
}

const parsed = parseGpx(await readFile(path, 'utf8'));

if (parsed.points.length === 0) {
  console.error('File không có trackpoint nào.');
  process.exit(1);
}

const step = Math.max(1, Math.floor(parsed.points.length / SAMPLE_COUNT));
const samples = parsed.points.filter((_, i) => i % step === 0);

console.log(`Kiểm tra ${samples.length} điểm mẫu trong tổng ${parsed.points.length}.`);
console.log(`Ngưỡng: ${LIMIT_METERS}m. Dịch vụ: ${config.orsUrl} (snap/foot-walking)`);
console.log('');

interface SnapResponse {
  locations?: ({ location: [number, number]; snapped_distance?: number } | null)[];
  error?: { message?: string } | string;
}

const response = await fetch(`${config.orsUrl}/v2/snap/foot-walking`, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    Authorization: config.orsApiKey,
  },
  body: JSON.stringify({
    locations: samples.map((p) => [p.lon, p.lat]),
    radius: SNAP_RADIUS_METERS,
  }),
});

if (!response.ok) {
  const body = (await response.json().catch(() => ({}))) as SnapResponse;
  const message = typeof body.error === 'string' ? body.error : body.error?.message;
  console.error(`Dịch vụ snap trả lỗi HTTP ${response.status}: ${message ?? 'không rõ'}`);
  process.exit(1);
}

const data = (await response.json()) as SnapResponse;
const locations = data.locations ?? [];

const deviations: number[] = [];
let failed = 0;

for (let i = 0; i < samples.length; i += 1) {
  const snapped = locations[i];
  if (!snapped) {
    // Không có đường nào trong bán kính tìm kiếm — tính là lệch quá ngưỡng.
    failed += 1;
    continue;
  }
  const [lon, lat] = snapped.location;
  deviations.push(snapped.snapped_distance ?? haversine(samples[i]!, { lat, lon }));
}

if (deviations.length === 0) {
  console.error('Không đo được điểm nào. Kiểm tra dịch vụ routing.');
  process.exit(1);
}

deviations.sort((a, b) => a - b);
const max = deviations[deviations.length - 1]!;
const p95 = deviations[Math.floor(deviations.length * 0.95)]!;
const median = deviations[Math.floor(deviations.length * 0.5)]!;
const over = deviations.filter((d) => d > LIMIT_METERS).length + failed;

console.log(`Đo được:        ${deviations.length} điểm (${failed} điểm không có đường trong ${SNAP_RADIUS_METERS}m)`);
console.log(`Trung vị:       ${median.toFixed(1)} m`);
console.log(`Phân vị 95:     ${p95.toFixed(1)} m`);
console.log(`Lớn nhất:       ${max.toFixed(1)} m`);
console.log(`Vượt ${LIMIT_METERS}m:       ${over} điểm (${((over / samples.length) * 100).toFixed(1)}%)`);
console.log('');

if (over > 0) {
  console.log('Có điểm vượt ngưỡng. Nguyên nhân thường gặp là biên độ nhiễu quá');
  console.log('lớn ở đoạn đường hẹp — giảm DEFAULT_MAX_OFFSET trong');
  console.log('src/core/models/gps-noise.ts, hoặc chọn preset nhiễu nhẹ hơn.');
  process.exit(1);
}

console.log('Mọi điểm nằm trong ngưỡng. Tiêu chí chấp nhận số 4 đạt.');
