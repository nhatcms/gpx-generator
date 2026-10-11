import type { Activity } from '../types';
import { haversine } from '../geo';
import { DIALECTS, type DeviceProfile } from './devices';

/** Strava cắt bớt các route vượt giới hạn này. */
export const MAX_POINTS = 25_000;
export const MIN_POINTS = 2;

/** Tốc độ phi lý: không ai di chuyển 100m trong một giây. */
const MAX_METERS_PER_SECOND = 100;

const MIN_ELEVATION = -500;
const MAX_ELEVATION = 9000;

/**
 * Kiểm tra một hoạt động trước khi ghi file. Mảng rỗng nghĩa là hợp lệ.
 *
 * Mỗi kiểm tra ở đây ứng với một cách Strava từ chối hoặc hiểu sai file:
 * thiếu điểm, thời gian không tăng, toạ độ ngoài miền, hoặc timestamp có phần
 * thập phân (dấu hiệu rõ ràng của dữ liệu máy sinh).
 */
export function validateActivity(activity: Activity): string[] {
  const errors: string[] = [];
  const { points } = activity;

  if (points.length < MIN_POINTS) {
    errors.push(`Hoạt động chỉ có ${points.length} điểm, cần tối thiểu ${MIN_POINTS}.`);
  }
  if (points.length > MAX_POINTS) {
    errors.push(
      `Hoạt động có ${points.length} điểm, vượt giới hạn ${MAX_POINTS} của Strava. ` +
        'Tăng ngưỡng thinning hoặc giảm tần số lấy mẫu.',
    );
  }

  for (let i = 0; i < points.length; i += 1) {
    const p = points[i]!;

    if (!Number.isFinite(p.lat) || p.lat < -90 || p.lat > 90) {
      errors.push(`Điểm ${i}: vĩ độ ${p.lat} ngoài miền [-90, 90].`);
    }
    if (!Number.isFinite(p.lon) || p.lon < -180 || p.lon > 180) {
      errors.push(`Điểm ${i}: kinh độ ${p.lon} ngoài miền [-180, 180].`);
    }
    if (
      !Number.isFinite(p.elevation) ||
      p.elevation < MIN_ELEVATION ||
      p.elevation > MAX_ELEVATION
    ) {
      errors.push(
        `Điểm ${i}: độ cao ${p.elevation}m ngoài miền [${MIN_ELEVATION}, ${MAX_ELEVATION}].`,
      );
    }

    if (Number.isNaN(p.time.getTime())) {
      errors.push(`Điểm ${i}: timestamp không hợp lệ.`);
    } else if (p.time.getUTCMilliseconds() !== 0) {
      errors.push(
        `Điểm ${i}: timestamp ${p.time.toISOString()} không rơi đúng giây tròn.`,
      );
    }

    if (i > 0) {
      const prev = points[i - 1]!;
      const dt = (p.time.getTime() - prev.time.getTime()) / 1000;

      if (dt <= 0) {
        errors.push(
          `Điểm ${i}: thời gian không tăng (${prev.time.toISOString()} → ${p.time.toISOString()}).`,
        );
      } else {
        const speed = haversine(prev, p) / dt;
        if (speed > MAX_METERS_PER_SECOND) {
          errors.push(
            `Điểm ${i}: tốc độ ${speed.toFixed(1)} m/s phi lý (vượt ${MAX_METERS_PER_SECOND}).`,
          );
        }
      }
    }
  }

  return errors;
}

/**
 * Kiểm tra file GPX đã sinh không lẫn phương ngữ extension.
 *
 * Một file khai `creator="Garmin Connect"` nhưng ghi nhịp tim trong namespace
 * Cluetrust là tổ hợp không thiết bị nào trên đời tạo ra, vì phần ghi file nằm
 * trong chính firmware của thiết bị. Đây là test chặn hồi quy cho ràng buộc đó.
 */
export function validateDialect(xml: string, device: DeviceProfile): string[] {
  const errors: string[] = [];
  const expected = device.dialect === 'none' ? null : DIALECTS[device.dialect];

  for (const [name, spec] of Object.entries(DIALECTS)) {
    const used = xml.includes(`${spec.prefix}:`) || xml.includes(spec.uri);
    if (used && spec !== expected) {
      errors.push(
        `File khai creator "${device.creator}" (phương ngữ ${device.dialect}) ` +
          `nhưng chứa thẻ thuộc phương ngữ ${name}.`,
      );
    }
  }

  // Namespace đã khai nhưng không thẻ nào dùng tới cũng là dấu hiệu template.
  const declared = [...xml.matchAll(/xmlns:([A-Za-z0-9]+)="([^"]+)"/g)];
  for (const [, prefix] of declared) {
    if (prefix === 'xsi') continue;
    const tagPattern = new RegExp(`<${prefix}:`);
    if (!tagPattern.test(xml)) {
      errors.push(`Namespace "${prefix}" được khai báo nhưng không thẻ nào dùng tới.`);
    }
  }

  return errors;
}
