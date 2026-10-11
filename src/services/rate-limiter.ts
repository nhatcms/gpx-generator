/**
 * Tiện ích chờ và giới hạn tốc độ gọi dịch vụ ngoài, huỷ được bằng
 * AbortSignal. Không phụ thuộc DOM — chạy được cả trong trình duyệt lẫn
 * script Node.
 */

/** Lỗi huỷ chuẩn: tầng gọi nhận ra qua `name === 'AbortError'`. */
export function abortError(signal?: AbortSignal): unknown {
  return signal?.reason ?? new DOMException('Đã huỷ.', 'AbortError');
}

export function isAbortError(err: unknown): boolean {
  return (err as { name?: unknown } | null)?.name === 'AbortError';
}

/** Chờ `ms` mili giây; signal huỷ thì từ chối ngay, không chờ hết. */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortError(signal));
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortError(signal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Giới hạn tốc độ theo lượt: mỗi lần `acquire` giữ một khe thời gian, các khe
 * cách nhau ít nhất `intervalMs`. Khe được giữ ngay khi gọi (đồng bộ) nên hai
 * nơi gọi cùng lúc vẫn xếp hàng đúng, không chen nhau.
 */
export class RateLimiter {
  private nextSlot = 0;

  constructor(
    readonly intervalMs: number,
    private readonly now: () => number = () => Date.now(),
  ) {}

  async acquire(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw abortError(signal);
    const now = this.now();
    const slot = Math.max(now, this.nextSlot);
    this.nextSlot = slot + this.intervalMs;
    try {
      await abortableSleep(slot - now, signal);
    } catch (err) {
      // Trả lại khe nếu chưa ai xếp sau — lượt huỷ không được làm chậm lượt sau.
      if (this.nextSlot === slot + this.intervalMs) this.nextSlot = slot;
      throw err;
    }
  }
}
