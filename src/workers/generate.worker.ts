/**
 * Worker sinh hoạt động: chạy `generateActivity` ngoài luồng chính để giao
 * diện không treo với tuyến dài (marathon mất vài giây).
 *
 * tsconfig chỉ nạp lib DOM — trộn thêm lib WebWorker gây trùng định nghĩa —
 * nên khai báo tối thiểu phần phạm vi worker cần dùng.
 */
import { runGeneration, type GenerateRequest, type GenerateResponse } from './protocol';

interface WorkerScope {
  onmessage: ((event: MessageEvent<GenerateRequest>) => void) | null;
  postMessage(message: GenerateResponse): void;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = (event) => {
  const response = runGeneration(event.data);
  try {
    scope.postMessage(response);
  } catch (err) {
    // Kết quả không clone được thì vẫn phải báo về, không để luồng chính chờ mãi.
    scope.postMessage({
      id: event.data.id,
      ok: false,
      error: `Không gửi được kết quả từ worker: ${err instanceof Error ? err.message : String(err)}`,
    });
  }
};
