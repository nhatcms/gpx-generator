/**
 * Đối chiếu đặc trưng thống kê giữa một file thật và một file sinh.
 *
 *   npm run compare:stats -- that.gpx sinh.gpx
 *
 * Ngưỡng chấp nhận 20% cho mỗi đặc trưng. Ngưỡng này rộng có chủ đích: dữ
 * liệu thật biến thiên nhiều giữa các buổi tập, và khớp quá sát một file cụ
 * thể là overfitting.
 */
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { parseGpx } from '../src/core/gpx/parse';
import { analyzeTrack, type GpxStatistics } from '../src/core/analysis';

const [realPath, generatedPath] = process.argv.slice(2);

if (!realPath || !generatedPath) {
  console.error('Sử dụng: npm run compare:stats -- <file-thật.gpx> <file-sinh.gpx>');
  process.exit(1);
}

const THRESHOLD = 0.2;

interface Feature {
  label: string;
  value: (s: GpxStatistics) => number;
  format: (v: number) => string;
  /** Đặc trưng ưu tiên: lệch ở đây nghĩa là mô hình sai về cấu trúc. */
  priority?: boolean;
  /** So sánh tuyệt đối thay vì tương đối (cho các tỉ lệ quanh 0). */
  absolute?: boolean;
}

const FEATURES: Feature[] = [
  {
    label: 'Khoảng lấy mẫu (s)',
    value: (s) => s.sampling.medianInterval,
    format: (v) => v.toFixed(2),
  },
  {
    label: 'Timestamp giây chẵn (%)',
    value: (s) => s.sampling.integerSecondRatio * 100,
    format: (v) => v.toFixed(0),
  },
  {
    label: 'Tương quan mật độ–độ cong',
    value: (s) => s.sampling.densityCurvatureCorrelation,
    format: (v) => v.toFixed(3),
    absolute: true,
  },
  {
    label: 'Tỉ lệ nhiễu ngang/dọc trục',
    value: (s) => s.noise.crossTrackRatio,
    format: (v) => v.toFixed(2),
    // Mô hình đẳng hướng cho tỉ lệ ~1 trong khi file phố thật cho 1,5–2,2 —
    // khoảng cách quá lớn để lọt qua ngưỡng 20%.
    priority: true,
  },
  {
    label: 'Cú nảy đa đường (lần/phút)',
    value: (s) => s.noise.multipathRate * 60,
    format: (v) => v.toFixed(2),
  },
  {
    label: 'Thời gian tương quan nhiễu (s)',
    value: (s) => s.noise.correlationTime,
    format: (v) => v.toFixed(1),
    // Một trong hai thứ phân biệt nhiễu có tương quan với nhiễu trắng.
    priority: true,
  },
  {
    label: 'RMS phần dư vị trí (m)',
    value: (s) => s.noise.horizontalRms,
    format: (v) => v.toFixed(2),
  },
  {
    label: 'Độ lệch chuẩn tốc độ (%)',
    value: (s) => s.speed.coefficientOfVariation * 100,
    format: (v) => v.toFixed(1),
  },
  {
    label: 'Năng lượng phổ > 0,1 Hz (%)',
    value: (s) => s.speed.highFrequencyEnergy * 100,
    format: (v) => v.toFixed(1),
    // Thứ hai trong cặp phân biệt nhiễu tương quan với nhiễu trắng.
    priority: true,
  },
  {
    label: 'Độ nhám elevation',
    value: (s) => s.elevation.roughness,
    format: (v) => v.toFixed(3),
  },
  {
    label: 'Tương quan dốc–tốc độ',
    value: (s) => s.elevation.gradeSpeedCorrelation,
    format: (v) => v.toFixed(3),
    absolute: true,
  },
];

const [realXml, generatedXml] = await Promise.all([
  readFile(realPath, 'utf8'),
  readFile(generatedPath, 'utf8'),
]);

const realStats = analyzeTrack(parseGpx(realXml).points);
const generatedStats = analyzeTrack(parseGpx(generatedXml).points);

console.log('');
console.log(`Thật: ${basename(realPath)}`);
console.log(`Sinh: ${basename(generatedPath)}`);
console.log('');
console.log('Đặc trưng                        Thật      Sinh      Lệch');
console.log('─'.repeat(62));

let failures = 0;
let priorityFailures = 0;

for (const feature of FEATURES) {
  const real = feature.value(realStats);
  const generated = feature.value(generatedStats);

  let deviation: number;
  let display: string;

  if (feature.absolute) {
    // Với các tỉ lệ quanh 0, sai số tương đối phóng đại vô nghĩa.
    deviation = Math.abs(generated - real);
    display = `${generated >= real ? '+' : '−'}${deviation.toFixed(3)}`;
  } else if (real === 0) {
    deviation = generated === 0 ? 0 : 1;
    display = generated === 0 ? '0%' : '—';
  } else {
    const relative = (generated - real) / real;
    deviation = Math.abs(relative);
    display = `${relative >= 0 ? '+' : '−'}${(Math.abs(relative) * 100).toFixed(1)}%`;
  }

  const limit = feature.absolute ? 0.2 : THRESHOLD;
  const over = deviation > limit;
  if (over) {
    failures += 1;
    if (feature.priority) priorityFailures += 1;
  }

  const marker = over ? (feature.priority ? ' ‼' : ' !') : '';
  console.log(
    `${feature.label.padEnd(32)}${feature.format(real).padStart(8)}` +
      `${feature.format(generated).padStart(10)}${display.padStart(10)}${marker}`,
  );
}

console.log('─'.repeat(62));
console.log('! vượt ngưỡng 20%   ‼ vượt ngưỡng ở đặc trưng ưu tiên');
console.log('');

if (priorityFailures > 0) {
  console.log(
    `${priorityFailures} đặc trưng ưu tiên lệch quá ngưỡng. Đây là các đại lượng`,
  );
  console.log(
    'phân biệt nhiễu có tương quan với nhiễu trắng, và phân biệt mô hình',
  );
  console.log('dị hướng với mô hình đẳng hướng — lệch ở đây thường nghĩa là mô');
  console.log('hình sai về cấu trúc chứ không phải sai tham số.');
  process.exit(1);
}

if (failures > 0) {
  console.log(`${failures} đặc trưng lệch quá ngưỡng. Chỉnh tham số trong`);
  console.log('NOISE_PRESETS rồi chạy lại.');
  process.exit(1);
}

console.log('Mọi đặc trưng nằm trong ngưỡng 20%.');
