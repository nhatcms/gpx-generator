import { describe, it, expect, afterAll } from 'vitest';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isAllowedOrsPath } from '../src/services/proxy-guard';
import { writeFileAtomic } from '../src/services/cache-middleware';

describe('proxy ORS chỉ mở cho directions và snap', () => {
  it('cho qua các đường dẫn app dùng', () => {
    for (const path of [
      '/v2/directions/foot-walking/geojson',
      '/v2/directions/cycling-regular/geojson',
      '/v2/directions/cycling-electric/json',
      '/v2/snap/foot-walking',
      '/v2/snap/foot-walking/json',
      '/v2/directions/foot-hiking/geojson?foo=1',
    ]) {
      expect(isAllowedOrsPath(path), path).toBe(true);
    }
  });

  it('chặn endpoint khác và mọi kiểu vòng qua', () => {
    for (const path of [
      '/',
      '',
      '/health',
      '/v2/isochrones/foot-walking',
      '/v2/matrix/foot-walking',
      '/geocode/search?text=x',
      '/v2/directions/../isochrones/foot-walking',
      '/v2/directions/foot-walking/../../matrix/x',
      '/v2/directions/%2e%2e/isochrones',
      '/v2/directions/foot-walking/geojson/extra',
      '/v2/snapx/foot-walking',
      '//v2/directions/foot-walking/geojson',
      '/v2/directions\\..\\matrix',
    ]) {
      expect(isAllowedOrsPath(path), path).toBe(false);
    }
  });
});

describe('cache middleware — ghi nguyên tử', () => {
  let dir = '';
  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('ghi đè file cũ, không để lại file tạm', async () => {
    dir = await mkdtemp(join(tmpdir(), 'gpx-cache-'));
    const path = join(dir, 'routes', 'abc.json');
    await writeFileAtomic(path, '{"v":1}');
    await writeFileAtomic(path, '{"v":2}');
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ v: 2 });
    expect(await readdir(join(dir, 'routes'))).toEqual(['abc.json']);
  });

  it('nhiều lần ghi đồng thời cùng khoá vẫn cho JSON hợp lệ', async () => {
    const path = join(dir, 'routes', 'race.json');
    const body = (n: number) => JSON.stringify({ n, pad: 'x'.repeat(50_000) });
    await Promise.all(Array.from({ length: 8 }, (_, n) => writeFileAtomic(path, body(n))));
    const parsed = JSON.parse(await readFile(path, 'utf8')) as { n: number };
    expect(parsed.n).toBeGreaterThanOrEqual(0);
    expect((await readdir(join(dir, 'routes'))).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });
});
