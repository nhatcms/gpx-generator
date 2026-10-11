/**
 * Đọc một file GPX và in bộ đặc trưng thống kê.
 *
 * Chạy trên file thật từ đồng hồ của bạn để lấy các con số cần đưa vào
 * NOISE_PRESETS, thay cho ước lượng từ tài liệu nghiên cứu.
 *
 *   npm run analyze:gpx -- tests/fixtures/reference/buoi-chay-pho.gpx
 */
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { parseGpx } from '../src/core/gpx/parse';
import { analyzeTrack } from '../src/core/analysis';
import { DIALECTS } from '../src/core/gpx/devices';

const files = process.argv.slice(2);

if (files.length === 0) {
  console.error('Sử dụng: npm run analyze:gpx -- <file.gpx> [file2.gpx ...]');
  console.error('');
  console.error('Cần tối thiểu ba file thật từ thiết bị bạn dùng:');
  console.error('  - một buổi chạy đường bằng trong thành phố');
  console.error('  - một buổi chạy có độ dốc đáng kể');
  console.error('  - một buổi đạp xe');
  console.error('');
  console.error('Xuất từ Strava (Hoạt động → ... → Xuất GPX) hoặc Garmin Connect.');
  console.error('Lưu dưới tests/fixtures/reference/ — thư mục đó đã có trong .gitignore');
  console.error('vì file GPX thật chứa vị trí nhà và thói quen đi lại của bạn.');
  process.exit(1);
}

function row(label: string, value: string): void {
  console.log(`  ${label.padEnd(34)}${value}`);
}

for (const path of files) {
  const xml = await readFile(path, 'utf8');
  const parsed = parseGpx(xml);

  console.log('');
  console.log('═'.repeat(58));
  console.log(basename(path));
  console.log('═'.repeat(58));

  if (parsed.points.length < 10) {
    console.log('  Quá ít trackpoint để phân tích.');
    continue;
  }

  const stats = analyzeTrack(parsed.points);

  console.log('\nFile');
  row('creator', parsed.creator ?? '(không khai)');
  row('tên hoạt động', parsed.name ?? '(không có)');

  // Đối chiếu phương ngữ extension với creator: chạy công cụ này trên các file
  // tham chiếu sẽ xác nhận bảng DIALECTS khai đúng phương ngữ cho từng hãng.
  const dialectsFound = Object.entries(DIALECTS)
    .filter(([, spec]) => xml.includes(spec.uri))
    .map(([name]) => name);
  row('phương ngữ extension', dialectsFound.length > 0 ? dialectsFound.join(', ') : '(không có)');

  console.log('\nLấy mẫu');
  row('số điểm', String(stats.sampling.pointCount));
  row('khoảng lấy mẫu trung bình (s)', stats.sampling.meanInterval.toFixed(2));
  row('khoảng lấy mẫu trung vị (s)', stats.sampling.medianInterval.toFixed(2));
  row(
    'timestamp giây chẵn (%)',
    (stats.sampling.integerSecondRatio * 100).toFixed(1),
  );
  row('số chữ số thập phân toạ độ', String(stats.sampling.coordinatePrecision));
  row(
    'tương quan mật độ–độ cong',
    stats.sampling.densityCurvatureCorrelation.toFixed(3),
  );

  console.log('\nNhiễu vị trí');
  row('RMS phần dư (m)', stats.noise.horizontalRms.toFixed(2));
  row('thời gian tương quan (s)', stats.noise.correlationTime.toFixed(1));
  row('tỉ lệ nhiễu ngang/dọc trục', stats.noise.crossTrackRatio.toFixed(2));
  row('cú nảy đa đường (lần/phút)', (stats.noise.multipathRate * 60).toFixed(2));
  row('biên độ cú nảy trung vị (m)', stats.noise.multipathMagnitude.toFixed(1));

  console.log('\nTốc độ');
  row('trung bình (m/s)', stats.speed.meanSpeed.toFixed(2));
  row('độ lệch chuẩn (%)', (stats.speed.coefficientOfVariation * 100).toFixed(1));
  row(
    'năng lượng phổ > 0,1 Hz (%)',
    (stats.speed.highFrequencyEnergy * 100).toFixed(1),
  );
  row('số lần dừng', String(stats.speed.stopCount));
  row('tổng thời gian dừng (s)', stats.speed.totalStopTime.toFixed(0));

  console.log('\nĐộ cao');
  row('độ nhám', stats.elevation.roughness.toFixed(3));
  row('gain ngưỡng 3m (m)', stats.elevation.gainAt3m.toFixed(0));
  row('gain ngưỡng 0m (m)', stats.elevation.gainAt0m.toFixed(0));
  row('tương quan dốc–tốc độ', stats.elevation.gradeSpeedCorrelation.toFixed(3));
}

console.log('');
console.log('─'.repeat(58));
console.log('Đưa các con số này vào NOISE_PRESETS trong');
console.log('src/core/models/gps-noise.ts:');
console.log('  correlationTime   ← thời gian tương quan');
console.log('  horizontalRms     ← RMS phần dư');
console.log('  crossTrackRatio   ← tỉ lệ nhiễu ngang/dọc trục');
console.log('  multipathRate     ← cú nảy mỗi phút chia 60');
console.log('  multipathMagnitude← biên độ cú nảy trung vị');
console.log('');
console.log('Ghi lại giá trị đo được và giá trị đã chọn vào');
console.log('docs/validation-report.md.');
