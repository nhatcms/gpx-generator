import { describe, it, expect } from 'vitest';
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const CORE = resolve(import.meta.dirname, '../src/core');

async function coreFiles(dir = CORE): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const out: string[] = [];
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await coreFiles(full)));
    else if (e.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

/**
 * Lõi sinh dữ liệu phải chạy được bằng Vitest thuần, không cần trình duyệt —
 * và sau này tách thành CLI nếu cần. Ràng buộc này dễ vi phạm vô tình khi
 * thêm một import tiện tay, nên nó được kiểm bằng test chứ không bằng quy ước.
 */
describe('ranh giới src/core', () => {
  it('không import React, MapLibre, uPlot hay module trình duyệt', async () => {
    const forbidden = /from\s+['"](react|react-dom|maplibre-gl|uplot)['"/]/;
    const offenders: string[] = [];

    for (const file of await coreFiles()) {
      const src = await readFile(file, 'utf8');
      if (forbidden.test(src)) offenders.push(file.replace(CORE, 'src/core'));
    }
    expect(offenders).toEqual([]);
  });

  it('không dùng API của DOM', async () => {
    // Bỏ qua các chuỗi trong chú thích; chỉ bắt cách dùng thực sự.
    const domUsage = /\b(document|window|localStorage|navigator|fetch)\s*\./;
    const offenders: string[] = [];

    for (const file of await coreFiles()) {
      const src = await readFile(file, 'utf8');
      const stripped = src
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      if (domUsage.test(stripped)) offenders.push(file.replace(CORE, 'src/core'));
    }
    expect(offenders).toEqual([]);
  });

  it('chỉ devices.ts chứa chuỗi phương ngữ, writer tra bảng', async () => {
    const offenders: string[] = [];
    for (const file of await coreFiles()) {
      if (file.endsWith('devices.ts')) continue;
      const src = await readFile(file, 'utf8');
      if (/gpxtpx|gpxdata/.test(src)) offenders.push(file.replace(CORE, 'src/core'));
    }
    expect(offenders).toEqual([]);
  });
});
