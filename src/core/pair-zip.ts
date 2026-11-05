import { strToU8, zipSync } from 'fflate';
import type { Activity } from './types';
import type { DeviceProfile } from './gpx/devices';
import { writeGpx } from './gpx/writer';

const pad = (n: number): string => String(n).padStart(2, '0');

/** `YYYY-MM-DD` theo giờ địa phương — ngày người dùng chọn, không phải ngày UTC. */
export function localDateStamp(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export interface PairFile {
  filename: string;
  xml: string;
}

/**
 * Tên file cho các ngày, theo ngày của A: `2026-11-05_A.gpx`, `2026-11-05_B.gpx`.
 * Hai ngày trùng ngày thì thêm giờ phút (`2026-11-05_0630_A.gpx`) để không đè nhau.
 */
export function pairFilenames(starts: readonly Date[]): { a: string; b: string }[] {
  const counts = new Map<string, number>();
  for (const d of starts) counts.set(localDateStamp(d), (counts.get(localDateStamp(d)) ?? 0) + 1);

  const used = new Set<string>();
  return starts.map((d) => {
    const date = localDateStamp(d);
    let stem = (counts.get(date) ?? 0) > 1 ? `${date}_${pad(d.getHours())}${pad(d.getMinutes())}` : date;
    // Vẫn trùng (cùng ngày, cùng phút) thì đánh số.
    for (let n = 2; used.has(stem); n += 1) stem = `${date}_${pad(d.getHours())}${pad(d.getMinutes())}-${n}`;
    used.add(stem);
    return { a: `${stem}_A.gpx`, b: `${stem}_B.gpx` };
  });
}

export interface PairActivities {
  a: Activity;
  b: Activity;
}

/** Ghi GPX cho mọi ngày và gói thành một file ZIP. */
export function buildPairZip(days: readonly PairActivities[], device: DeviceProfile): {
  zip: Uint8Array;
  files: PairFile[];
} {
  const first = (act: Activity): Date => act.points[0]!.time;
  const names = pairFilenames(days.map((d) => first(d.a)));
  const files: PairFile[] = days.flatMap((d, i) => [
    { filename: names[i]!.a, xml: writeGpx(d.a, device) },
    { filename: names[i]!.b, xml: writeGpx(d.b, device) },
  ]);
  const entries: Record<string, Uint8Array> = {};
  for (const f of files) entries[f.filename] = strToU8(f.xml);
  return { zip: zipSync(entries, { level: 6 }), files };
}
