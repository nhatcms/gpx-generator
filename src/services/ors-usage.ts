import { appendFile, mkdir } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname, resolve } from 'node:path';
import type { Connect, Plugin } from 'vite';

/**
 * Đếm các lượt gọi OpenRouteService đi qua proxy của dev server.
 *
 * Khi ORS báo hết quota mà dashboard của người dùng còn lượt, cần một con số
 * độc lập để đối chiếu: app đã thực sự gọi bao nhiêu lần, lúc nào, kết quả ra
 * sao. Mỗi lượt ghi một dòng vào `.cache/ors-calls.log`; tóm tắt xem ở
 * `/api/ors-usage`.
 */
const LOG_FILE = resolve(process.cwd(), '.cache', 'ors-calls.log');

interface Call {
  at: number;
  status: number;
  path: string;
}

/** Giữ lượt gọi trong 24 giờ gần nhất (đủ cho cả quota phút lẫn ngày). */
const calls: Call[] = [];
const DAY_MS = 24 * 3600 * 1000;

function prune(now: number): void {
  while (calls.length > 0 && now - calls[0]!.at > DAY_MS) calls.shift();
}

export interface OrsUsage {
  /** Lượt gọi trong 60 giây qua. */
  lastMinute: number;
  /** Lượt gọi trong 24 giờ qua (kể từ khi dev server chạy). */
  lastDay: number;
  /** Trong 24 giờ qua: thành công / hết quota / lỗi khác. */
  ok: number;
  quota: number;
  other: number;
  /** Thời điểm dev server bắt đầu đếm — trước đó không biết. */
  since: string;
}

const startedAt = new Date().toISOString();

export function orsUsage(now = Date.now()): OrsUsage {
  prune(now);
  let ok = 0;
  let quota = 0;
  let other = 0;
  let lastMinute = 0;
  for (const c of calls) {
    if (now - c.at <= 60_000) lastMinute += 1;
    if (c.status >= 200 && c.status < 300) ok += 1;
    else if (c.status === 403 || c.status === 429) quota += 1;
    else other += 1;
  }
  return { lastMinute, lastDay: calls.length, ok, quota, other, since: startedAt };
}

/** Ghi nhận một lượt gọi — gắn vào sự kiện `proxyRes` của proxy ORS. */
export function recordOrsCall(path: string, status: number): void {
  const now = Date.now();
  calls.push({ at: now, status, path });
  prune(now);
  const line = `${new Date(now).toISOString()}\t${status}\t${path}\n`;
  void mkdir(dirname(LOG_FILE), { recursive: true })
    .then(() => appendFile(LOG_FILE, line, 'utf8'))
    .catch(() => undefined);
  if (status === 403 || status === 429) {
    const u = orsUsage(now);
    console.warn(
      `[ors] ${status} — ORS báo hết lượt. App đã gọi ${u.lastMinute} lượt/phút, ` +
        `${u.lastDay} lượt từ ${u.since} (thành công ${u.ok}). Chi tiết: .cache/ors-calls.log`,
    );
  }
}

function handle(_req: IncomingMessage, res: ServerResponse): void {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(orsUsage()));
}

/** `/api/ors-usage`: số lượt app đã gọi ORS, cho giao diện hiển thị khi báo lỗi quota. */
export function orsUsagePlugin(): Plugin {
  const mount = (middlewares: Connect.Server): void => {
    middlewares.use('/api/ors-usage', handle);
  };
  return {
    name: 'gpx-gen-ors-usage',
    configureServer(server) {
      mount(server.middlewares);
    },
    configurePreviewServer(server) {
      mount(server.middlewares);
    },
  };
}
