import { mkdir, readFile, writeFile, stat, readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { Plugin } from 'vite';

const CACHE_ROOT = resolve(process.cwd(), '.cache');
const WARN_BYTES = 100 * 1024 * 1024;

/** Chỉ cho phép hai không gian khoá, tránh path traversal qua tham số URL. */
const NAMESPACES = new Set(['routes', 'elevation']);

function safePath(namespace: string, key: string): string | null {
  if (!NAMESPACES.has(namespace)) return null;
  // Khoá do client gửi lên, nên chỉ nhận ký tự an toàn cho tên file.
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(key)) return null;
  return join(CACHE_ROOT, namespace, `${key}.json`);
}

async function directorySize(dir: string): Promise<number> {
  let total = 0;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      total += await directorySize(full);
    } else {
      try {
        total += (await stat(full)).size;
      } catch {
        // File biến mất giữa chừng — bỏ qua, đây chỉ là ước lượng để cảnh báo.
      }
    }
  }
  return total;
}

let warnedAboutSize = false;

async function warnIfLarge(): Promise<void> {
  if (warnedAboutSize) return;
  const size = await directorySize(CACHE_ROOT);
  if (size > WARN_BYTES) {
    warnedAboutSize = true;
    const mb = (size / 1024 / 1024).toFixed(0);
    console.warn(
      `[cache] Thư mục .cache đã ${mb}MB. Chạy "npm run cache:clear" để xoá.`,
    );
  }
}

function readBody(req: import('node:http').IncomingMessage): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      // Một response route đầy đủ cho tuyến dài vẫn dưới mức này.
      if (size > 32 * 1024 * 1024) {
        reject(new Error('Payload cache quá lớn.'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolvePromise(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/**
 * Cache file JSON trên đĩa, phục vụ qua dev server.
 *
 * Theo ràng buộc không dùng cơ sở dữ liệu: route và elevation đều là dữ liệu
 * bất biến (mạng đường đổi rất chậm, địa hình không đổi) nên không có TTL.
 */
export function cachePlugin(): Plugin {
  return {
    name: 'gpx-gen-cache',
    configureServer(server) {
      server.middlewares.use('/api/cache', (req, res) => {
        void (async () => {
          try {
            const url = new URL(req.url ?? '', 'http://localhost');
            const namespace = url.searchParams.get('ns') ?? '';
            const key = url.searchParams.get('key') ?? '';
            const path = safePath(namespace, key);

            if (!path) {
              res.statusCode = 400;
              res.end(JSON.stringify({ error: 'Khoá cache không hợp lệ.' }));
              return;
            }

            if (req.method === 'GET') {
              try {
                const body = await readFile(path, 'utf8');
                res.setHeader('Content-Type', 'application/json');
                res.end(body);
              } catch {
                res.statusCode = 404;
                res.end(JSON.stringify({ error: 'miss' }));
              }
              return;
            }

            if (req.method === 'PUT') {
              const body = await readBody(req);
              // Xác nhận là JSON hợp lệ trước khi ghi, để lần đọc sau không hỏng.
              JSON.parse(body);
              await mkdir(dirname(path), { recursive: true });
              await writeFile(path, body, 'utf8');
              void warnIfLarge();
              res.statusCode = 204;
              res.end();
              return;
            }

            res.statusCode = 405;
            res.end(JSON.stringify({ error: 'Phương thức không hỗ trợ.' }));
          } catch (err) {
            res.statusCode = 500;
            res.end(JSON.stringify({ error: (err as Error).message }));
          }
        })();
      });
    },
  };
}
