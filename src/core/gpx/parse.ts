import type { GeoPoint } from '../types';

export interface ParsedTrackPoint extends GeoPoint {
  elevation?: number;
  time?: Date;
}

export interface ParsedGpx {
  name: string | null;
  creator: string | null;
  points: ParsedTrackPoint[];
}

/**
 * Đọc trackpoint từ nội dung một file GPX.
 *
 * Dùng cho hai việc: nhập file GPX hỏng để snap lại vào mạng đường (phase 4),
 * và phân tích file tham chiếu thật để hiệu chỉnh tham số (phase 6).
 *
 * Viết bằng regex thay vì DOMParser để lõi chạy được cả trong Node lẫn trình
 * duyệt mà không cần phụ thuộc DOM.
 */
export function parseGpx(xml: string): ParsedGpx {
  const points: ParsedTrackPoint[] = [];

  const creatorMatch = /<gpx[^>]*\screator="([^"]*)"/.exec(xml);
  const nameMatch = /<trk>[\s\S]*?<name>([\s\S]*?)<\/name>/.exec(xml);

  const trkptPattern = /<trkpt\s[^>]*?lat="([-\d.]+)"[^>]*?lon="([-\d.]+)"[^>]*?(?:\/>|>([\s\S]*?)<\/trkpt>)/g;

  for (const match of xml.matchAll(trkptPattern)) {
    const lat = Number(match[1]);
    const lon = Number(match[2]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

    const point: ParsedTrackPoint = { lat, lon };
    const body = match[3];

    if (body) {
      const ele = /<ele>([-\d.eE+]+)<\/ele>/.exec(body);
      if (ele) {
        const value = Number(ele[1]);
        if (Number.isFinite(value)) point.elevation = value;
      }

      const time = /<time>([^<]+)<\/time>/.exec(body);
      if (time) {
        // Chuẩn GPX quy định thời gian là UTC. Thiếu hậu tố múi giờ thì
        // `new Date` hiểu là giờ máy đang chạy — file nhập trên máy giờ Việt
        // Nam sẽ lệch 7 tiếng.
        const text = time[1]!.trim();
        const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(text);
        const parsed = new Date(hasZone || !text.includes('T') ? text : `${text}Z`);
        if (!Number.isNaN(parsed.getTime())) point.time = parsed;
      }
    }

    points.push(point);
  }

  return {
    name: nameMatch ? decodeXmlEntities(nameMatch[1]!.trim()) : null,
    creator: creatorMatch ? decodeXmlEntities(creatorMatch[1]!) : null,
    points,
  };
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}
