import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Connect, Plugin } from 'vite';

/** Tiền tố proxy ORS trên dev server, khớp với `server.proxy` trong vite.config.ts. */
export const ORS_PROXY_PREFIX = '/api/routing/ors';

/**
 * Đường dẫn ORS mà app thật sự dùng: tìm đường và snap. Tên profile chỉ gồm
 * chữ thường và gạch nối — chặn luôn `..`, `%2e` và mọi kiểu vòng qua.
 */
const ALLOWED_ORS_PATH = /^\/v2\/(?:directions|snap)\/[a-z]+(?:-[a-z]+)*(?:\/(?:json|geojson))?\/?$/;

/**
 * Đường dẫn (sau tiền tố proxy) có được chuyển tiếp tới ORS không.
 *
 * Proxy gắn API key vào mọi request đi qua nó. Chạy `vite --host` là cả mạng
 * LAN gọi được proxy, nên không giới hạn thì bất kỳ ai cũng dùng khoá của bạn
 * cho mọi endpoint ORS (isochrones, matrix…) và đốt quota.
 */
export function isAllowedOrsPath(path: string): boolean {
  const pathname = path.split('?', 1)[0] ?? '';
  return ALLOWED_ORS_PATH.test(pathname);
}

function guard(req: IncomingMessage, res: ServerResponse, next: () => void): void {
  const url = req.url ?? '';
  if (!url.startsWith(ORS_PROXY_PREFIX)) {
    next();
    return;
  }
  if (isAllowedOrsPath(url.slice(ORS_PROXY_PREFIX.length))) {
    next();
    return;
  }
  res.statusCode = 403;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ error: 'Proxy ORS chỉ mở cho /v2/directions và /v2/snap.' }));
}

/**
 * Chặn proxy ORS ngoài các đường dẫn cho phép. Middleware gắn trong
 * `configureServer` chạy trước middleware proxy nội bộ của Vite, nên request
 * bị chặn không bao giờ tới được proxy.
 */
export function orsProxyGuard(): Plugin {
  const mount = (middlewares: Connect.Server): void => {
    middlewares.use(guard);
  };
  return {
    name: 'gpx-gen-ors-proxy-guard',
    configureServer(server) {
      mount(server.middlewares);
    },
    configurePreviewServer(server) {
      mount(server.middlewares);
    },
  };
}
