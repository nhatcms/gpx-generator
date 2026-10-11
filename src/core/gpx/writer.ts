import type { Activity, ActivityMode, TrackPoint } from '../types';
import { DIALECTS, type DeviceProfile, type DialectSpec } from './devices';

/** Strava ánh xạ các giá trị này sang Run và Ride. */
const TRACK_TYPE: Record<ActivityMode, string> = {
  run: 'running',
  bike: 'cycling',
};

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * ISO 8601 UTC, luôn giây chẵn.
 *
 * Ném lỗi thay vì âm thầm cắt mili giây: phase 3 chịu trách nhiệm đưa mọi
 * timestamp về giây tròn, nên mili giây khác 0 ở đây là lỗi của bước trước và
 * phải lộ ra tại đó chứ không bị che ở writer.
 */
function formatTime(time: Date): string {
  if (Number.isNaN(time.getTime())) {
    throw new Error('Trackpoint có timestamp không hợp lệ.');
  }
  if (time.getUTCMilliseconds() !== 0) {
    throw new Error(
      `Timestamp phải rơi đúng giây tròn, nhận được ${time.toISOString()}. ` +
        'Thiết bị GPS thật lấy mẫu theo xung 1Hz nên không bao giờ ghi phần thập phân.',
    );
  }
  return time.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** Điểm này có mang dữ liệu nào cần tới extension không. */
function hasExtensionData(p: TrackPoint): boolean {
  return (
    p.heartRate !== undefined ||
    p.cadence !== undefined ||
    p.temperature !== undefined
  );
}

function renderExtensions(
  p: TrackPoint,
  spec: DialectSpec,
  recordsTemperature: boolean,
  indent: string,
): string {
  const fields: string[] = [];
  const { prefix, tags } = spec;

  if (p.heartRate !== undefined) {
    const v = Math.round(p.heartRate);
    fields.push(`<${prefix}:${tags.heartRate}>${v}</${prefix}:${tags.heartRate}>`);
  }
  if (p.cadence !== undefined) {
    const v = Math.round(p.cadence);
    fields.push(`<${prefix}:${tags.cadence}>${v}</${prefix}:${tags.cadence}>`);
  }
  if (p.temperature !== undefined && recordsTemperature) {
    const v = p.temperature.toFixed(1);
    fields.push(`<${prefix}:${tags.temperature}>${v}</${prefix}:${tags.temperature}>`);
  }

  if (fields.length === 0) return '';

  const inner = indent + '  ';
  if (spec.wrapper === null) {
    // Cluetrust đặt thẻ trực tiếp dưới extensions.
    return (
      `${indent}<extensions>\n` +
      fields.map((f) => `${inner}${f}\n`).join('') +
      `${indent}</extensions>\n`
    );
  }

  const deep = inner + '  ';
  return (
    `${indent}<extensions>\n` +
    `${inner}<${prefix}:${spec.wrapper}>\n` +
    fields.map((f) => `${deep}${f}\n`).join('') +
    `${inner}</${prefix}:${spec.wrapper}>\n` +
    `${indent}</extensions>\n`
  );
}

/**
 * Sinh file GPX 1.1 cho một hoạt động.
 *
 * Namespace extension lấy từ `DIALECTS[device.dialect]`, và chỉ được khai báo
 * khi thực sự có điểm mang dữ liệu sinh trắc — khai thừa một namespace không
 * dùng là dấu hiệu file sinh bằng template.
 */
export function writeGpx(activity: Activity, device: DeviceProfile): string {
  const { points } = activity;
  if (points.length === 0) {
    throw new Error('Hoạt động không có điểm nào để ghi.');
  }

  const spec = device.dialect === 'none' ? null : DIALECTS[device.dialect];
  const usesExtensions = spec !== null && points.some(hasExtensionData);

  const coordDigits = device.coordinatePrecision;
  const out: string[] = [];

  out.push('<?xml version="1.0" encoding="UTF-8"?>\n');
  out.push('<gpx version="1.1"\n');
  out.push(`     creator="${escapeXml(device.creator)}"\n`);
  out.push('     xmlns="http://www.topografix.com/GPX/1/1"\n');
  out.push('     xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"\n');
  if (usesExtensions) {
    out.push(`     xmlns:${spec.prefix}="${spec.uri}"\n`);
  }
  out.push(
    '     xsi:schemaLocation="http://www.topografix.com/GPX/1/1 ' +
      'http://www.topografix.com/GPX/1/1/gpx.xsd">\n',
  );

  out.push('  <metadata>\n');
  out.push(`    <time>${formatTime(points[0]!.time)}</time>\n`);
  out.push('  </metadata>\n');

  out.push('  <trk>\n');
  out.push(`    <name>${escapeXml(activity.name)}</name>\n`);
  out.push(`    <type>${TRACK_TYPE[activity.mode]}</type>\n`);
  out.push('    <trkseg>\n');

  for (const p of points) {
    const lat = p.lat.toFixed(coordDigits);
    const lon = p.lon.toFixed(coordDigits);
    out.push(`      <trkpt lat="${lat}" lon="${lon}">\n`);
    out.push(`        <ele>${p.elevation.toFixed(1)}</ele>\n`);
    out.push(`        <time>${formatTime(p.time)}</time>\n`);
    if (spec !== null && hasExtensionData(p)) {
      out.push(renderExtensions(p, spec, device.recordsTemperature, '        '));
    }
    out.push('      </trkpt>\n');
  }

  out.push('    </trkseg>\n');
  out.push('  </trk>\n');
  out.push('</gpx>\n');

  return out.join('');
}

/** Tên file theo mẫu `{ngày}-{loại}-{quãng}km.gpx`. */
export function suggestFilename(activity: Activity, distanceMeters: number): string {
  const first = activity.points[0];
  const date = first ? first.time.toISOString().slice(0, 10) : 'activity';
  const km = (distanceMeters / 1000).toFixed(0);
  return `${date}-${activity.mode}-${km}km.gpx`;
}
