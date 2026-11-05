import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  reducer,
  createInitialState,
  persistSession,
  restoreSession,
  restoreParams,
  suggestName,
  SESSION_VERSION,
  type Action,
} from '../src/state/store';
import { RouteRunner, type RouteResolver, type ResolvedRoute } from '../src/hooks/route-runner';
import { GenerationRunner, type WorkerLike } from '../src/hooks/generation-runner';
import type {
  GeneratedActivity,
  GenerateRequest,
  GenerateResponse,
} from '../src/workers/protocol';
import type { GeoPoint, RoutePoint } from '../src/core/types';
import { DEVICES } from '../src/core/gpx/devices';
import { NOISE_PRESETS } from '../src/core/models/gps-noise';
import { AUTO_NOISE_PRESET } from '../src/core/models/road-environment';
import {
  formatDuration,
  parseDuration,
  formatPace,
  paceFromDistance,
  combineDateTime,
  toDateInput,
  toTimeInput,
  isPaceReasonable,
  formatTempo,
} from '../src/state/format';

const p = (lat: number, lon: number) => ({ lat, lon });

describe('reducer — waypoint', () => {
  it('thêm waypoint vào cuối', () => {
    let state = createInitialState();
    state = reducer(state, { type: 'addWaypoint', point: p(10, 106) });
    state = reducer(state, { type: 'addWaypoint', point: p(11, 107) });
    expect(state.waypoints).toHaveLength(2);
    expect(state.waypoints[1]).toEqual(p(11, 107));
  });

  it('chèn waypoint vào giữa', () => {
    let state = createInitialState();
    state = reducer(state, { type: 'setWaypoints', points: [p(10, 106), p(12, 108)] });
    state = reducer(state, { type: 'insertWaypoint', index: 1, point: p(11, 107) });
    expect(state.waypoints.map((w) => w.lat)).toEqual([10, 11, 12]);
  });

  it('di chuyển waypoint', () => {
    let state = createInitialState();
    state = reducer(state, { type: 'setWaypoints', points: [p(10, 106), p(11, 107)] });
    state = reducer(state, { type: 'moveWaypoint', index: 0, point: p(10.5, 106.5) });
    expect(state.waypoints[0]).toEqual(p(10.5, 106.5));
  });

  it('xoá waypoint', () => {
    let state = createInitialState();
    state = reducer(state, { type: 'setWaypoints', points: [p(10, 106), p(11, 107), p(12, 108)] });
    state = reducer(state, { type: 'removeWaypoint', index: 1 });
    expect(state.waypoints.map((w) => w.lat)).toEqual([10, 12]);
  });

  it('chỉ số ngoài miền không làm hỏng trạng thái', () => {
    let state = createInitialState();
    state = reducer(state, { type: 'setWaypoints', points: [p(10, 106)] });
    expect(reducer(state, { type: 'removeWaypoint', index: 5 })).toBe(state);
    expect(reducer(state, { type: 'moveWaypoint', index: -1, point: p(0, 0) })).toBe(state);
  });

  it('đóng vòng thêm điểm trùng điểm đầu', () => {
    let state = createInitialState();
    state = reducer(state, { type: 'setWaypoints', points: [p(10, 106), p(11, 107)] });
    state = reducer(state, { type: 'closeLoop' });
    expect(state.waypoints).toHaveLength(3);
    expect(state.waypoints[2]).toEqual(state.waypoints[0]);
  });

  it('đóng vòng cần ít nhất 2 điểm', () => {
    let state = createInitialState();
    state = reducer(state, { type: 'addWaypoint', point: p(10, 106) });
    expect(reducer(state, { type: 'closeLoop' })).toBe(state);
  });

  it('đổi waypoint làm route và kết quả đã sinh hết hiệu lực', () => {
    let state = createInitialState();
    state = reducer(state, {
      type: 'setRoute',
      route: [{ lat: 10, lon: 106, distance: 0 }],
      distance: 100,
      provider: 'openrouteservice',
    });
    expect(state.route).not.toBeNull();

    state = reducer(state, { type: 'addWaypoint', point: p(11, 107) });
    expect(state.route).toBeNull();
    expect(state.generated).toBeNull();
  });
});

describe('reducer — trạng thái khác', () => {
  it('setError chuyển status sang error, xoá lỗi đưa về idle', () => {
    let state = createInitialState();
    state = reducer(state, { type: 'setError', error: 'hỏng' });
    expect(state.status).toBe('error');

    state = reducer(state, { type: 'setError', error: null });
    expect(state.status).toBe('idle');
  });

  it('đổi tham số giữ nguyên route nhưng xoá kết quả đã sinh', () => {
    let state = createInitialState();
    state = reducer(state, {
      type: 'setRoute',
      route: [{ lat: 10, lon: 106, distance: 0 }],
      distance: 100,
      provider: 'openrouteservice',
    });
    state = reducer(state, { type: 'updateParams', patch: { targetDistance: 5000 } });

    expect(state.route).not.toBeNull();
    expect(state.generated).toBeNull();
    expect(state.params.targetDistance).toBe(5000);
  });

  it('setRoute lưu cảnh báo provider', () => {
    let state = createInitialState();
    state = reducer(state, {
      type: 'setRoute',
      route: [],
      distance: 0,
      provider: 'openrouteservice',
      warning: 'đã lùi profile',
    });
    expect(state.routeWarning).toBe('đã lùi profile');
  });
});

describe('localStorage', () => {
  function fakeStorage(): Storage {
    const map = new Map<string, string>();
    return {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
      clear: () => map.clear(),
      key: () => null,
      length: 0,
    } as Storage;
  }

  it('lưu rồi khôi phục giữ nguyên waypoint và tham số', () => {
    const storage = fakeStorage();
    let state = createInitialState();
    state = reducer(state, { type: 'setWaypoints', points: [p(10.77, 106.7), p(10.78, 106.71)] });
    state = reducer(state, { type: 'updateParams', patch: { targetDistance: 7500, seed: 42 } });

    persistSession(state, storage);
    const restored = restoreSession(storage);

    expect(restored.waypoints).toHaveLength(2);
    expect(restored.params.targetDistance).toBe(7500);
    expect(restored.params.seed).toBe(42);
    expect(restored.params.startTime).toBeInstanceOf(Date);
  });

  it('không lưu route và generated', () => {
    const storage = fakeStorage();
    let state = createInitialState();
    state = reducer(state, {
      type: 'setRoute',
      route: [{ lat: 10, lon: 106, distance: 0 }],
      distance: 100,
      provider: 'openrouteservice',
    });
    persistSession(state, storage);
    expect(restoreSession(storage).route).toBeNull();
  });

  it('dữ liệu hỏng không làm sập ứng dụng', () => {
    const storage = fakeStorage();
    for (const junk of ['{', 'null', '[]', '{"waypoints":"không phải mảng"}', '{"params":5}']) {
      storage.setItem('gpx-gen-session', junk);
      const restored = restoreSession(storage);
      expect(restored.waypoints).toEqual([]);
      expect(restored.params.startTime).toBeInstanceOf(Date);
    }
  });

  it('bỏ qua waypoint có toạ độ không hợp lệ', () => {
    const storage = fakeStorage();
    storage.setItem(
      'gpx-gen-session',
      JSON.stringify({
        waypoints: [{ lat: 10, lon: 106 }, { lat: 'x', lon: 1 }, { lat: NaN, lon: 2 }],
        params: {},
      }),
    );
    expect(restoreSession(storage).waypoints).toHaveLength(1);
  });

  it('startTime hỏng lùi về mặc định', () => {
    const storage = fakeStorage();
    storage.setItem(
      'gpx-gen-session',
      JSON.stringify({ waypoints: [], params: { startTime: 'không phải ngày' } }),
    );
    expect(Number.isNaN(restoreSession(storage).params.startTime.getTime())).toBe(false);
  });
});

describe('localStorage — kiểm từng trường', () => {
  function storageWith(payload: unknown): Storage {
    const map = new Map<string, string>([['gpx-gen-session', JSON.stringify(payload)]]);
    return {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
      clear: () => map.clear(),
      key: () => null,
      length: 0,
    } as Storage;
  }

  it('phiên lưu mang version hiện tại', () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
    } as Storage;
    persistSession(createInitialState(), storage);
    expect(JSON.parse(map.get('gpx-gen-session')!).version).toBe(SESSION_VERSION);
  });

  it('khoá thiết bị, preset nhiễu, môn không còn tồn tại thì về mặc định', () => {
    const fallback = createInitialState();
    const restored = restoreSession(
      storageWith({
        version: SESSION_VERSION,
        waypoints: [],
        params: {
          mode: 'swim',
          deviceKey: 'garminFenix99',
          noisePreset: 'moonBase',
          durationBasis: 'whenever',
          targetDistance: -5,
          targetDuration: 'một tiếng',
          seed: 77,
        },
      }),
    );
    expect(restored.params.mode).toBe(fallback.params.mode);
    expect(restored.params.deviceKey).toBe(fallback.params.deviceKey);
    expect(restored.params.noisePreset).toBe(fallback.params.noisePreset);
    expect(restored.params.durationBasis).toBe(fallback.params.durationBasis);
    expect(restored.params.targetDistance).toBe(fallback.params.targetDistance);
    expect(restored.params.targetDuration).toBe(fallback.params.targetDuration);
    // Trường hợp lệ vẫn giữ.
    expect(restored.params.seed).toBe(77);
  });

  it('giữ các giá trị hợp lệ, kể cả preset "auto" và preset cố định', () => {
    for (const noisePreset of [AUTO_NOISE_PRESET, ...Object.keys(NOISE_PRESETS)]) {
      const restored = restoreSession(
        storageWith({ version: SESSION_VERSION, waypoints: [], params: { noisePreset } }),
      );
      expect(restored.params.noisePreset).toBe(noisePreset);
    }
    for (const deviceKey of Object.keys(DEVICES)) {
      const restored = restoreSession(storageWith({ waypoints: [], params: { deviceKey } }));
      expect(restored.params.deviceKey).toBe(deviceKey);
    }
    expect(restoreSession(storageWith({ params: { mode: 'bike' } })).params.mode).toBe('bike');
  });

  it('phiên cũ không có version vẫn đọc được', () => {
    const restored = restoreSession(
      storageWith({ waypoints: [{ lat: 10, lon: 106 }], params: { targetDistance: 4200 } }),
    );
    expect(restored.waypoints).toHaveLength(1);
    expect(restored.params.targetDistance).toBe(4200);
  });

  it('phiên của phiên bản mới hơn bị bỏ qua', () => {
    const restored = restoreSession(
      storageWith({ version: SESSION_VERSION + 1, waypoints: [{ lat: 10, lon: 106 }], params: {} }),
    );
    expect(restored.waypoints).toEqual([]);
  });

  it('sinh trắc chỉ khôi phục số hợp lệ; rỗng thì tắt', () => {
    expect(
      restoreSession(storageWith({ params: { biometrics: {} } })).params.biometrics,
    ).toBeUndefined();
    expect(
      restoreSession(storageWith({ params: { biometrics: { averageHeartRate: 'x' } } })).params
        .biometrics,
    ).toBeUndefined();
    expect(
      restoreSession(storageWith({ params: { biometrics: { averageCadence: 86, maxHeartRate: -1 } } }))
        .params.biometrics,
    ).toEqual({ averageCadence: 86 });
  });

  it('restoreParams không bao giờ ném với đầu vào rác', () => {
    const fallback = createInitialState().params;
    for (const junk of [null, 5, 'abc', [], { mode: null, seed: Infinity, startTime: 12 }]) {
      const params = restoreParams(junk, fallback);
      expect(params.startTime).toBeInstanceOf(Date);
      expect(Number.isFinite(params.seed)).toBe(true);
    }
  });
});

describe('reducer — generationCancelled', () => {
  it('chỉ thoát trạng thái khi vẫn đang sinh', () => {
    let state = createInitialState();
    state = reducer(state, { type: 'setStatus', status: 'generating' });
    expect(reducer(state, { type: 'generationCancelled' }).status).toBe('idle');

    state = reducer(state, { type: 'setStatus', status: 'routing' });
    expect(reducer(state, { type: 'generationCancelled' })).toBe(state);
  });
});

/** Promise điều khiển được từ ngoài, để giả lập request về muộn. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const routeResult = (tag: number): ResolvedRoute => ({
  route: [{ lat: tag, lon: 106, distance: 0 }],
  distance: tag,
  provider: 'fake',
});

describe('RouteRunner — request cũ không ghi đè trạng thái mới (tiêu chí #10)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('waypoint đổi khi request đang bay: huỷ ngay, kết quả cũ bị bỏ', async () => {
    const calls: { signal: AbortSignal; d: ReturnType<typeof deferred<ResolvedRoute>> }[] = [];
    const resolver: RouteResolver = (_wps, _mode, signal) => {
      const d = deferred<ResolvedRoute>();
      calls.push({ signal, d });
      return d.promise;
    };
    const actions: Action[] = [];
    const runner = new RouteRunner(resolver, (a) => actions.push(a), 300);

    runner.update([p(10, 106), p(11, 107)], 'run');
    await vi.advanceTimersByTimeAsync(300);
    expect(calls).toHaveLength(1);

    // Đổi waypoint: request đầu bị huỷ ngay, không đợi hết debounce.
    runner.update([p(10, 106), p(12, 108)], 'run');
    expect(calls[0]!.signal.aborted).toBe(true);

    await vi.advanceTimersByTimeAsync(300);
    expect(calls).toHaveLength(2);

    // Request mới về trước, request cũ (phớt lờ abort) về sau.
    calls[1]!.d.resolve(routeResult(2));
    await vi.advanceTimersByTimeAsync(0);
    calls[0]!.d.resolve(routeResult(1));
    await vi.advanceTimersByTimeAsync(0);

    const routes = actions.filter((a) => a.type === 'setRoute');
    expect(routes).toHaveLength(1);
    expect(routes[0]).toMatchObject({ distance: 2 });
  });

  it('còn dưới 2 waypoint: huỷ request đang bay và trả trạng thái về nghỉ', async () => {
    const calls: { signal: AbortSignal; d: ReturnType<typeof deferred<ResolvedRoute>> }[] = [];
    const resolver: RouteResolver = (_wps, _mode, signal) => {
      const d = deferred<ResolvedRoute>();
      calls.push({ signal, d });
      return d.promise;
    };
    const actions: Action[] = [];
    const runner = new RouteRunner(resolver, (a) => actions.push(a), 300);

    runner.update([p(10, 106), p(11, 107)], 'run');
    await vi.advanceTimersByTimeAsync(300);
    runner.update([p(10, 106)], 'run');

    expect(calls[0]!.signal.aborted).toBe(true);
    expect(actions[actions.length - 1]).toEqual({ type: 'setStatus', status: 'idle' });

    calls[0]!.d.resolve(routeResult(1));
    await vi.advanceTimersByTimeAsync(1000);
    expect(actions.some((a) => a.type === 'setRoute')).toBe(false);
  });

  it('lỗi của request cũ không hiện thành lỗi của tuyến mới', async () => {
    const pending: ReturnType<typeof deferred<ResolvedRoute>>[] = [];
    const resolver: RouteResolver = () => {
      const d = deferred<ResolvedRoute>();
      pending.push(d);
      return d.promise;
    };
    const actions: Action[] = [];
    const runner = new RouteRunner(resolver, (a) => actions.push(a), 300);

    runner.update([p(10, 106), p(11, 107)], 'run');
    await vi.advanceTimersByTimeAsync(300);
    runner.update([p(10, 106), p(12, 108)], 'bike');
    pending[0]!.reject(new Error('HTTP 500 của request cũ'));
    await vi.advanceTimersByTimeAsync(0);

    expect(actions.some((a) => a.type === 'setError')).toBe(false);
  });

  it('debounce: kéo liên tục chỉ gọi một lần với waypoint cuối', async () => {
    const seen: GeoPoint[][] = [];
    const resolver: RouteResolver = async (wps) => {
      seen.push(wps);
      return routeResult(wps.length);
    };
    const runner = new RouteRunner(resolver, () => undefined, 300);
    for (let i = 0; i < 10; i += 1) {
      runner.update([p(10, 106), p(11 + i * 0.001, 107)], 'run');
      await vi.advanceTimersByTimeAsync(50);
    }
    await vi.advanceTimersByTimeAsync(300);
    expect(seen).toHaveLength(1);
    expect(seen[0]![1]!.lat).toBeCloseTo(11.009, 6);
  });

  it('báo bước lấy độ cao chỉ khi còn là thế hệ hiện tại', async () => {
    let phase: ((p: 'elevating') => void) | null = null;
    const d = deferred<ResolvedRoute>();
    const resolver: RouteResolver = (_w, _m, _s, onPhase) => {
      phase = onPhase;
      return d.promise;
    };
    const actions: Action[] = [];
    const runner = new RouteRunner(resolver, (a) => actions.push(a), 0);
    runner.update([p(10, 106), p(11, 107)], 'run');
    await vi.advanceTimersByTimeAsync(0);
    runner.dispose();
    phase!('elevating');
    expect(actions.some((a) => a.type === 'setStatus' && a.status === 'elevating')).toBe(false);
  });
});

describe('GenerationRunner', () => {
  const route: RoutePoint[] = [
    { lat: 10, lon: 106, distance: 0 },
    { lat: 10.001, lon: 106, distance: 110 },
  ];

  function fakeResult(seed: number): GeneratedActivity {
    return {
      activity: { mode: 'run', name: `seed ${seed}`, points: [] },
      summary: { warnings: [] } as unknown as GeneratedActivity['summary'],
      stopIntervals: [],
    };
  }

  class FakeWorker implements WorkerLike {
    onmessage: ((event: MessageEvent<GenerateResponse>) => void) | null = null;
    onerror: ((event: ErrorEvent) => void) | null = null;
    posted: GenerateRequest[] = [];
    terminated = false;
    postMessage(message: GenerateRequest): void {
      this.posted.push(message);
    }
    terminate(): void {
      this.terminated = true;
    }
    reply(request: GenerateRequest): void {
      this.onmessage?.({
        data: { id: request.id, ok: true, result: fakeResult(request.params.seed) },
      } as MessageEvent<GenerateResponse>);
    }
  }

  function setup(withWorker: boolean) {
    const workers: FakeWorker[] = [];
    let latest = { route: route as RoutePoint[] | null, params: createInitialState().params };
    const events: string[] = [];
    const runner = new GenerationRunner(
      withWorker
        ? () => {
            const w = new FakeWorker();
            workers.push(w);
            return w;
          }
        : null,
      {
        latest: () => latest,
        onResult: (r) => events.push(`result:${r.activity.name}`),
        onError: (m) => events.push(`error:${m}`),
        onCancelled: () => events.push('cancelled'),
        onRunning: (r) => events.push(`running:${r}`),
      },
      (request) => ({ id: request.id, ok: true, result: fakeResult(request.params.seed) }),
    );
    const setLatest = (next: Partial<typeof latest>): void => {
      latest = { ...latest, ...next };
    };
    return { runner, workers, events, setLatest, params: () => latest.params };
  }

  it('phản hồi của yêu cầu cũ bị bỏ; yêu cầu mới terminate worker đang bận', () => {
    const { runner, workers, events, params } = setup(true);
    runner.start(route, params());
    const first = workers[0]!;
    const firstRequest = first.posted[0]!;

    runner.start(route, params());
    expect(first.terminated).toBe(true);
    const second = workers[1]!;

    // Worker cũ (đã bị gỡ handler) không còn đường báo về; giả lập phản hồi
    // mang mã cũ đi qua worker mới cũng phải bị bỏ.
    second.onmessage?.({
      data: { id: firstRequest.id, ok: true, result: fakeResult(-1) },
    } as MessageEvent<GenerateResponse>);
    expect(events.filter((e) => e.startsWith('result'))).toEqual([]);

    second.reply(second.posted[0]!);
    expect(events.filter((e) => e.startsWith('result'))).toHaveLength(1);
    expect(runner.running).toBe(false);
  });

  it('tham số đổi trong lúc sinh: kết quả bị bỏ và báo huỷ', () => {
    const { runner, workers, events, setLatest, params } = setup(true);
    runner.start(route, params());
    setLatest({ params: { ...params(), targetDistance: 1234 } });
    runner.invalidateIfStale();
    expect(events).toContain('cancelled');
    expect(workers[0]!.terminated).toBe(true);
    expect(runner.running).toBe(false);
  });

  it('"Tính lại" gửi tham số mới trước khi store kịp cập nhật vẫn nhận kết quả', () => {
    const { runner, workers, events, setLatest, params } = setup(true);
    const next = { ...params(), seed: params().seed + 1 };
    runner.start(route, next);
    // Store cập nhật sau đó, khớp với tham số đã gửi.
    setLatest({ params: next });
    runner.invalidateIfStale();
    workers[0]!.reply(workers[0]!.posted[0]!);
    expect(events).toContain(`result:seed ${next.seed}`);
    expect(events).not.toContain('cancelled');
  });

  it('lỗi của lõi trong worker tới được giao diện', () => {
    const { runner, workers, events, params } = setup(true);
    runner.start(route, params());
    const w = workers[0]!;
    w.onmessage?.({
      data: { id: w.posted[0]!.id, ok: false, error: 'Tuyến quá ngắn.' },
    } as MessageEvent<GenerateResponse>);
    expect(events).toContain('error:Tuyến quá ngắn.');
  });

  it('worker hỏng lúc nạp thì chạy lại đồng bộ', async () => {
    vi.useFakeTimers();
    try {
      const { runner, workers, events, params } = setup(true);
      runner.start(route, params());
      workers[0]!.onerror?.({ preventDefault: () => undefined } as ErrorEvent);
      await vi.advanceTimersByTimeAsync(0);
      expect(events.some((e) => e.startsWith('result'))).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('không có Worker thì chạy đồng bộ, vẫn theo quy tắc thế hệ', async () => {
    vi.useFakeTimers();
    try {
      const { runner, events, params } = setup(false);
      runner.start(route, { ...params(), seed: 1 });
      runner.start(route, params());
      await vi.advanceTimersByTimeAsync(0);
      const results = events.filter((e) => e.startsWith('result'));
      expect(results).toEqual([`result:seed ${params().seed}`]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('định dạng thời gian', () => {
  it('formatDuration cho hh:mm:ss', () => {
    expect(formatDuration(0)).toBe('00:00:00');
    expect(formatDuration(3723)).toBe('01:02:03');
    expect(formatDuration(50 * 60)).toBe('00:50:00');
  });

  it('parse rồi format qua lại không mất mát', () => {
    for (const seconds of [0, 59, 60, 3600, 3723, 7199]) {
      expect(parseDuration(formatDuration(seconds))).toBe(seconds);
    }
  });

  it('parseDuration nhận cả mm:ss', () => {
    expect(parseDuration('50:00')).toBe(3000);
    expect(parseDuration('5:30')).toBe(330);
  });

  it('parseDuration từ chối chuỗi không hợp lệ', () => {
    for (const bad of ['', 'abc', '1:2:3:4', '1:99', '99:99:99', '-1:00']) {
      expect(parseDuration(bad)).toBeNull();
    }
  });
});

describe('pace', () => {
  it('tính pace từ quãng đường và thời gian', () => {
    // 10km trong 50 phút = 5:00/km.
    expect(paceFromDistance(10_000, 3000)).toBe(300);
    expect(formatPace(300)).toBe('5:00');
  });

  it('chiều ngược lại khớp', () => {
    const pace = paceFromDistance(10_000, 3000);
    expect((10_000 / 1000) * pace).toBe(3000);
  });

  it('làm tròn 59,6 giây thành phút kế tiếp, không ra "m:60"', () => {
    expect(formatPace(299.7)).toBe('5:00');
    expect(formatPace(359.8)).toBe('6:00');
  });

  it('giá trị phi lý cho chuỗi trống', () => {
    expect(formatPace(0)).toBe('--:--');
    expect(formatPace(Number.NaN)).toBe('--:--');
  });

  it('đạp xe hiển thị km/h thay vì phút/km', () => {
    expect(formatTempo('bike', 20_000, 3600)).toBe('20.0 km/h');
    expect(formatTempo('run', 10_000, 3000)).toBe('5:00 /km');
  });

  it('cảnh báo pace ngoài khoảng hợp lý', () => {
    expect(isPaceReasonable('run', 300)).toBe(true);
    expect(isPaceReasonable('run', 120)).toBe(false); // nhanh hơn 2:30/km
    expect(isPaceReasonable('run', 800)).toBe(false); // chậm hơn 12:00/km
    expect(isPaceReasonable('bike', 3600 / 25)).toBe(true);
  });
});

describe('múi giờ', () => {
  it('ngày + giờ địa phương cho đúng Date', () => {
    const date = combineDateTime('2026-10-11', '06:30');
    expect(date).not.toBeNull();
    expect(date!.getFullYear()).toBe(2026);
    expect(date!.getMonth()).toBe(9);
    expect(date!.getDate()).toBe(11);
    expect(date!.getHours()).toBe(6);
    expect(date!.getMinutes()).toBe(30);
  });

  it('round-trip qua input date/time giữ nguyên giá trị', () => {
    const original = new Date(2026, 9, 11, 6, 30, 0, 0);
    const back = combineDateTime(toDateInput(original), toTimeInput(original));
    expect(back!.getTime()).toBe(original.getTime());
  });

  it('chuỗi không hợp lệ trả null', () => {
    expect(combineDateTime('không phải ngày', '06:30')).toBeNull();
    expect(combineDateTime('2026-10-11', '25:99')).toBeNull();
    expect(combineDateTime('2026-13-11', '06:30')).toBeNull();
    // Ngày không tồn tại bị cuộn sang tháng sau nếu không kiểm tra lại.
    expect(combineDateTime('2026-02-31', '06:30')).toBeNull();
  });
});

describe('suggestName', () => {
  it('gợi ý theo giờ trong ngày và loại hoạt động', () => {
    expect(suggestName(new Date(2026, 9, 11, 6, 30), 'run')).toBe('Chạy buổi sáng');
    expect(suggestName(new Date(2026, 9, 11, 16, 0), 'bike')).toBe('Đạp xe buổi chiều');
    expect(suggestName(new Date(2026, 9, 11, 20, 0), 'run')).toBe('Chạy buổi tối');
  });
});

import { parsePace } from '../src/state/format';
describe('parsePace — dấu phân cách', () => {
  it('"8,3" là 8:30, "8,30" là 8:30, "8:3" là 8:03, "8" là 8:00', () => {
    expect(parsePace('8,3')).toBe(510);
    expect(parsePace('8.3')).toBe(510);
    expect(parsePace('8,30')).toBe(510);
    expect(parsePace('8:30')).toBe(510);
    expect(parsePace('8:3')).toBe(483);
    expect(parsePace('8')).toBe(480);
    expect(parsePace('8,65')).toBeNull();
  });
});
