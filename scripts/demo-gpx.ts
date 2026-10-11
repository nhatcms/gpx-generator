/**
 * Sinh một file GPX từ dữ liệu cứng, để mắt thường kiểm tra bằng gpx.studio.
 * Đây là điều kiện hoàn thành số 3 của phase 1.
 */
import { writeFile } from 'node:fs/promises';
import { writeGpx } from '../src/core/gpx/writer';
import { validateActivity, validateDialect } from '../src/core/gpx/validate';
import { DEVICES } from '../src/core/gpx/devices';
import { destination } from '../src/core/geo';
import type { Activity, TrackPoint } from '../src/core/types';

const device = DEVICES.garminForerunner!;
const start = Date.UTC(2026, 9, 11, 6, 30, 0);

// Một vòng chạy quanh hồ Con Rùa, TP.HCM: 600 điểm, 1 điểm mỗi giây.
const points: TrackPoint[] = [];
let cur = { lat: 10.7826, lon: 106.6956 };
for (let i = 0; i < 600; i += 1) {
  points.push({
    lat: cur.lat,
    lon: cur.lon,
    elevation: 10 + 3 * Math.sin((i / 600) * 2 * Math.PI),
    time: new Date(start + i * 1000),
  });
  cur = destination(cur, (i / 600) * 2 * Math.PI, 2.8);
}

const activity: Activity = { mode: 'run', name: 'Chạy buổi sáng', points };

const errors = validateActivity(activity);
if (errors.length > 0) {
  console.error('Hoạt động không hợp lệ:');
  for (const e of errors) console.error('  -', e);
  process.exit(1);
}

const xml = writeGpx(activity, device);

const dialectErrors = validateDialect(xml, device);
if (dialectErrors.length > 0) {
  console.error('Lỗi phương ngữ:');
  for (const e of dialectErrors) console.error('  -', e);
  process.exit(1);
}

const out = 'demo-activity.gpx';
await writeFile(out, xml, 'utf8');

const withMillis = [...xml.matchAll(/<time>([^<]+)<\/time>/g)].filter(
  (m) => !/T\d{2}:\d{2}:\d{2}Z$/.test(m[1]!),
);

console.log(`Đã ghi ${out}`);
console.log(`  Số điểm:            ${points.length}`);
console.log(`  Timestamp mili giây: ${withMillis.length} (phải là 0)`);
console.log(`  Kích thước:         ${(xml.length / 1024).toFixed(1)} KB`);
