import type { ActivityParams, RoutePoint } from '../core/types';
import {
  runGeneration,
  type GeneratedActivity,
  type GenerateRequest,
  type GenerateResponse,
} from '../workers/protocol';

/** Phần của `Worker` mà runner dùng — test thay bằng đối tượng giả. */
export interface WorkerLike {
  postMessage(message: GenerateRequest): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<GenerateResponse>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
}

export interface GenerationCallbacks {
  /** Tuyến và tham số hiện tại, đọc lúc kết quả về để bỏ kết quả lỗi thời. */
  latest(): { route: RoutePoint[] | null; params: ActivityParams };
  onResult(result: GeneratedActivity): void;
  onError(message: string): void;
  /** Yêu cầu bị bỏ vì đầu vào đã đổi — giao diện thoát trạng thái "đang sinh". */
  onCancelled(): void;
  onRunning(running: boolean): void;
}

/** So tham số theo nội dung; `Date` tuần tự hoá thành chuỗi ISO nên so được. */
export function paramsKey(params: ActivityParams): string {
  return JSON.stringify(params);
}

interface Pending {
  request: GenerateRequest;
  key: string;
}

/**
 * Điều phối sinh hoạt động qua Web Worker, tách khỏi React để test được.
 *
 * Mỗi yêu cầu mang một mã thế hệ; phản hồi mang mã cũ bị bỏ. Yêu cầu mới tới
 * khi worker đang bận thì worker cũ bị terminate — tính tiếp kết quả sắp bị
 * bỏ chỉ làm chậm kết quả mới. Không có `Worker` (test, môi trường Node) hoặc
 * worker hỏng lúc nạp thì chạy đồng bộ, cùng quy tắc thế hệ.
 */
export class GenerationRunner {
  private nextId = 0;
  private pending: Pending | null = null;
  private worker: WorkerLike | null = null;
  private workerBroken = false;

  constructor(
    private readonly createWorker: (() => WorkerLike) | null,
    private readonly callbacks: GenerationCallbacks,
    /** Hàm chạy đồng bộ khi không có worker; test thay để khỏi gọi lõi thật. */
    private readonly runLocally: (request: GenerateRequest) => GenerateResponse = runGeneration,
  ) {}

  get running(): boolean {
    return this.pending !== null;
  }

  start(route: RoutePoint[], params: ActivityParams): void {
    this.nextId += 1;
    const request: GenerateRequest = { id: this.nextId, route, params };

    if (this.pending && this.worker) this.dropWorker();
    this.pending = { request, key: paramsKey(params) };
    this.callbacks.onRunning(true);

    const worker = this.ensureWorker();
    if (worker) {
      worker.postMessage(request);
    } else {
      this.runSync(request);
    }
  }

  /**
   * Bỏ yêu cầu đang chạy nếu tuyến hoặc tham số đã đổi so với lúc gửi. Gọi
   * mỗi khi đầu vào đổi, để trạng thái "đang sinh" không treo tới khi kết quả
   * lỗi thời về.
   */
  invalidateIfStale(): void {
    if (this.pending && !this.matchesLatest(this.pending)) this.cancel();
  }

  cancel(): void {
    if (!this.pending) return;
    this.pending = null;
    // Worker đang tính kết quả sẽ bị bỏ — dừng hẳn cho đỡ tốn CPU.
    if (this.worker) this.dropWorker();
    this.callbacks.onRunning(false);
    this.callbacks.onCancelled();
  }

  dispose(): void {
    this.pending = null;
    if (this.worker) this.dropWorker();
  }

  private matchesLatest(pending: Pending): boolean {
    const { route, params } = this.callbacks.latest();
    return route === pending.request.route && paramsKey(params) === pending.key;
  }

  private ensureWorker(): WorkerLike | null {
    if (this.worker) return this.worker;
    if (!this.createWorker || this.workerBroken) return null;
    try {
      const worker = this.createWorker();
      worker.onmessage = (event) => this.finish(event.data);
      worker.onerror = (event) => this.handleWorkerFailure(event);
      this.worker = worker;
      return worker;
    } catch {
      this.workerBroken = true;
      return null;
    }
  }

  private dropWorker(): void {
    const worker = this.worker;
    this.worker = null;
    if (!worker) return;
    worker.onmessage = null;
    worker.onerror = null;
    worker.terminate();
  }

  /**
   * Lỗi ở cấp worker (nạp module hỏng, CSP chặn…) — lỗi của lõi đã được bắt
   * trong worker và về qua `onmessage`. Chuyển hẳn sang chạy đồng bộ và chạy
   * lại yêu cầu đang chờ, thay vì để người dùng kẹt ở "đang sinh".
   */
  private handleWorkerFailure(event: ErrorEvent): void {
    event.preventDefault?.();
    this.workerBroken = true;
    this.dropWorker();
    if (this.pending) this.runSync(this.pending.request);
  }

  private runSync(request: GenerateRequest): void {
    // Nhường một frame để giao diện kịp vẽ trạng thái đang xử lý.
    setTimeout(() => {
      if (this.pending?.request.id !== request.id) return;
      this.finish(this.runLocally(request));
    }, 0);
  }

  private finish(response: GenerateResponse): void {
    const pending = this.pending;
    if (!pending || response.id !== pending.request.id) return;
    this.pending = null;
    this.callbacks.onRunning(false);

    if (!this.matchesLatest(pending)) {
      this.callbacks.onCancelled();
      return;
    }
    if (response.ok) {
      this.callbacks.onResult(response.result);
    } else {
      this.callbacks.onError(response.error);
    }
  }
}
