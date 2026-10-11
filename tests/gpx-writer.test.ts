import { describe, it, expect } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import { writeGpx } from '../src/core/gpx/writer';
import { validateActivity, validateDialect, MAX_POINTS } from '../src/core/gpx/validate';
import { DEVICES, DIALECTS, type DeviceProfile } from '../src/core/gpx/devices';
import type { Activity, TrackPoint } from '../src/core/types';

const BASE = Date.UTC(2026, 9, 11, 6, 30, 0);

function makePoints(n: number, extra: Partial<TrackPoint> = {}): TrackPoint[] {
  return Array.from({ length: n }, (_, i) => ({
    lat: 10.7769 + i * 0.0001,
    lon: 106.7009 + i * 0.0001,
    elevation: 12.4 + i * 0.1,
    time: new Date(BASE + i * 1000),
    ...extra,
  }));
}

function makeActivity(points: TrackPoint[], name = 'Morning Run'): Activity {
  return { mode: 'run', name, points };
}

const garmin = DEVICES.garminForerunner!;

/** Hồ sơ dựng tạm để xác nhận writer thực sự đọc bảng DIALECTS. */
const cluetrustDevice: DeviceProfile = {
  creator: 'Some Cluetrust Device',
  dialect: 'cluetrust',
  sampleRate: 1,
  recordsTemperature: true,
  coordinatePrecision: 6,
  simplifyTolerance: 1,
  maxGapSeconds: 1,
};

describe('writeGpx — cấu trúc cơ bản', () => {
  it('parse được và có đúng số trkpt', () => {
    const xml = writeGpx(makeActivity(makePoints(10)), garmin);
    const doc = new DOMParser().parseFromString(xml, 'text/xml');
    expect(doc.getElementsByTagName('parsererror')).toHaveLength(0);
    expect(doc.getElementsByTagName('trkpt')).toHaveLength(10);
  });

  it('mọi trkpt đều có con <time>', () => {
    const xml = writeGpx(makeActivity(makePoints(5)), garmin);
    const doc = new DOMParser().parseFromString(xml, 'text/xml');
    const pts = doc.getElementsByTagName('trkpt');
    for (let i = 0; i < pts.length; i += 1) {
      expect(pts[i]!.getElementsByTagName('time')).toHaveLength(1);
    }
  });

  it('ánh xạ type: run → running, bike → cycling', () => {
    const run = writeGpx({ ...makeActivity(makePoints(3)), mode: 'run' }, garmin);
    const bike = writeGpx({ ...makeActivity(makePoints(3)), mode: 'bike' }, garmin);
    expect(run).toContain('<type>running</type>');
    expect(bike).toContain('<type>cycling</type>');
  });

  it('ném lỗi khi không có điểm nào', () => {
    expect(() => writeGpx(makeActivity([]), garmin)).toThrow(/không có điểm/i);
  });
});

describe('writeGpx — timestamp giây chẵn', () => {
  it('mọi <time> khớp /T\\d{2}:\\d{2}:\\d{2}Z$/, không có mili giây', () => {
    const xml = writeGpx(makeActivity(makePoints(20)), garmin);
    const times = [...xml.matchAll(/<time>([^<]+)<\/time>/g)].map((m) => m[1]!);
    expect(times.length).toBeGreaterThan(0);
    for (const t of times) {
      expect(t).toMatch(/T\d{2}:\d{2}:\d{2}Z$/);
    }
  });

  it('ném lỗi khi nhận timestamp có mili giây, thay vì âm thầm cắt', () => {
    const pts = makePoints(3);
    pts[1] = { ...pts[1]!, time: new Date(BASE + 1374) };
    expect(() => writeGpx(makeActivity(pts), garmin)).toThrow(/giây tròn/);
  });
});

describe('writeGpx — extension và namespace', () => {
  it('không có sinh trắc thì không có <extensions> và không khai gpxtpx', () => {
    const xml = writeGpx(makeActivity(makePoints(5)), garmin);
    expect(xml).not.toContain('<extensions>');
    expect(xml).not.toContain(DIALECTS.garmin.uri);
    expect(xml).not.toContain('gpxtpx');
  });

  it('có nhịp tim thì sinh gpxtpx:hr với giá trị đúng', () => {
    const xml = writeGpx(makeActivity(makePoints(3, { heartRate: 142 })), garmin);
    expect(xml).toContain('<gpxtpx:hr>142</gpxtpx:hr>');
    expect(xml).toContain(`xmlns:gpxtpx="${DIALECTS.garmin.uri}"`);
    expect(xml).toContain('<gpxtpx:TrackPointExtension>');
  });

  it('cadence dùng thẻ cad của phương ngữ Garmin', () => {
    const xml = writeGpx(makeActivity(makePoints(3, { cadence: 87 })), garmin);
    expect(xml).toContain('<gpxtpx:cad>87</gpxtpx:cad>');
  });

  it('bỏ nhiệt độ khi thiết bị không ghi nhiệt độ', () => {
    const noTemp = DEVICES.garminSmartRecording!;
    const xml = writeGpx(makeActivity(makePoints(3, { temperature: 29.5 })), noTemp);
    expect(xml).not.toContain('atemp');
  });

  it('phương ngữ cluetrust đảo ngược kết quả — writer đọc bảng, không hardcode', () => {
    const xml = writeGpx(makeActivity(makePoints(3, { heartRate: 142, cadence: 87 })), cluetrustDevice);
    expect(xml).toContain('gpxdata:hr');
    expect(xml).toContain('<gpxdata:cadence>87</gpxdata:cadence>');
    expect(xml).toContain(DIALECTS.cluetrust.uri);
    expect(xml).not.toContain('gpxtpx');
    expect(xml).not.toContain(DIALECTS.garmin.uri);
    // Cluetrust không có wrapper TrackPointExtension.
    expect(xml).not.toContain('TrackPointExtension');
  });

  it('file Garmin không lẫn chuỗi hay URI Cluetrust', () => {
    const xml = writeGpx(makeActivity(makePoints(3, { heartRate: 150 })), garmin);
    expect(xml).not.toContain('gpxdata');
    expect(xml).not.toContain(DIALECTS.cluetrust.uri);
  });

  it('mọi namespace đã khai đều có thẻ dùng tới, và ngược lại', () => {
    for (const device of [garmin, cluetrustDevice]) {
      for (const pts of [makePoints(3), makePoints(3, { heartRate: 140 })]) {
        const xml = writeGpx(makeActivity(pts), device);
        expect(validateDialect(xml, device)).toEqual([]);
      }
    }
  });
});

describe('writeGpx — escape và làm tròn', () => {
  it('escape & và < trong tên hoạt động', () => {
    const xml = writeGpx(makeActivity(makePoints(3), 'Run & <Fun>'), garmin);
    expect(xml).toContain('<name>Run &amp; &lt;Fun&gt;</name>');
    expect(xml).not.toContain('<name>Run & <Fun></name>');
  });

  it('làm tròn toạ độ theo coordinatePrecision của thiết bị', () => {
    const pts: TrackPoint[] = [
      { lat: 10.123456789012, lon: 106.987654321098, elevation: 10, time: new Date(BASE) },
      { lat: 10.223456789012, lon: 106.887654321098, elevation: 11, time: new Date(BASE + 1000) },
    ];

    const sevenDigits = writeGpx(makeActivity(pts), garmin);
    expect(sevenDigits).toContain('lat="10.1234568"');

    const sixDigits = writeGpx(makeActivity(pts), DEVICES.garminSmartRecording!);
    expect(sixDigits).toContain('lat="10.123457"');
    // Không bao giờ ghi 15 chữ số kiểu toString() mặc định.
    expect(sixDigits).not.toContain('10.123456789012');
  });

  it('độ cao làm tròn 1 chữ số thập phân', () => {
    const pts = makePoints(2).map((p) => ({ ...p, elevation: 12.456789 }));
    const xml = writeGpx(makeActivity(pts), garmin);
    expect(xml).toContain('<ele>12.5</ele>');
  });
});

describe('validateActivity', () => {
  it('chuỗi hợp lệ không có lỗi', () => {
    expect(validateActivity(makeActivity(makePoints(100)))).toEqual([]);
  });

  it('bắt thời gian lùi', () => {
    const pts = makePoints(5);
    pts[3] = { ...pts[3]!, time: new Date(BASE) };
    expect(validateActivity(makeActivity(pts)).join()).toMatch(/thời gian không tăng/);
  });

  it('bắt thời gian trùng', () => {
    const pts = makePoints(5);
    pts[3] = { ...pts[3]!, time: pts[2]!.time };
    expect(validateActivity(makeActivity(pts)).join()).toMatch(/thời gian không tăng/);
  });

  it('bắt quá 25.000 điểm', () => {
    const pts = makePoints(MAX_POINTS + 1);
    expect(validateActivity(makeActivity(pts)).join()).toMatch(/vượt giới hạn/);
  });

  it('bắt chuỗi quá ngắn', () => {
    expect(validateActivity(makeActivity(makePoints(1))).join()).toMatch(/tối thiểu/);
  });

  it('bắt toạ độ ngoài miền', () => {
    const pts = makePoints(3);
    pts[1] = { ...pts[1]!, lat: 91 };
    expect(validateActivity(makeActivity(pts)).join()).toMatch(/vĩ độ/);

    const pts2 = makePoints(3);
    pts2[1] = { ...pts2[1]!, lon: 181 };
    expect(validateActivity(makeActivity(pts2)).join()).toMatch(/kinh độ/);
  });

  it('bắt độ cao ngoài miền', () => {
    const pts = makePoints(3);
    pts[1] = { ...pts[1]!, elevation: 12000 };
    expect(validateActivity(makeActivity(pts)).join()).toMatch(/độ cao/);
  });

  it('bắt timestamp có mili giây', () => {
    const pts = makePoints(3);
    pts[1] = { ...pts[1]!, time: new Date(BASE + 1500) };
    expect(validateActivity(makeActivity(pts)).join()).toMatch(/giây tròn/);
  });

  it('bắt tốc độ phi lý', () => {
    const pts = makePoints(3);
    pts[1] = { ...pts[1]!, lat: 11.9 };
    expect(validateActivity(makeActivity(pts)).join()).toMatch(/phi lý/);
  });
});

describe('parseGpx — đọc ngược file đã ghi', () => {
  it('round-trip: ghi rồi đọc lại cho đúng toạ độ và thời gian', async () => {
    const { parseGpx } = await import('../src/core/gpx/parse');
    const points = makePoints(20, { heartRate: 150 });
    const xml = writeGpx(makeActivity(points, 'Chạy & nghỉ'), garmin);

    const parsed = parseGpx(xml);
    expect(parsed.points).toHaveLength(20);
    expect(parsed.creator).toBe(garmin.creator);
    expect(parsed.name).toBe('Chạy & nghỉ');

    for (let i = 0; i < points.length; i += 1) {
      expect(parsed.points[i]!.lat).toBeCloseTo(points[i]!.lat, 6);
      expect(parsed.points[i]!.lon).toBeCloseTo(points[i]!.lon, 6);
      expect(parsed.points[i]!.time!.getTime()).toBe(points[i]!.time.getTime());
    }
  });

  it('đọc được file thiếu <ele> và thiếu <time>', async () => {
    const { parseGpx } = await import('../src/core/gpx/parse');
    const minimal = `<?xml version="1.0"?>
<gpx version="1.1" creator="Thiết bị lạ">
  <trk><trkseg>
    <trkpt lat="10.7769" lon="106.7009"></trkpt>
    <trkpt lat="10.7779" lon="106.7019"/>
  </trkseg></trk>
</gpx>`;
    const parsed = parseGpx(minimal);
    expect(parsed.points).toHaveLength(2);
    expect(parsed.points[0]!.elevation).toBeUndefined();
    expect(parsed.points[0]!.time).toBeUndefined();
  });

  it('file rỗng hoặc không phải GPX cho mảng rỗng', async () => {
    const { parseGpx } = await import('../src/core/gpx/parse');
    expect(parseGpx('').points).toEqual([]);
    expect(parseGpx('<html><body>xin chào</body></html>').points).toEqual([]);
  });
});
