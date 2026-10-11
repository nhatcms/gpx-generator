import { describe, it, expect } from 'vitest';
import {
  reducer,
  createInitialState,
  persistSession,
  restoreSession,
  suggestName,
} from '../src/state/store';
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
