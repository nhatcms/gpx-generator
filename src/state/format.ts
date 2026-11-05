import type { ActivityMode } from '../core/types';
import { getProfile } from '../core/activities';

/** `hh:mm:ss` từ số giây. */
export function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  const seconds = s % 60;
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

/** Đọc `hh:mm:ss` hoặc `mm:ss`. Trả null khi không hợp lệ. */
export function parseDuration(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d{1,3}(:\d{1,2}){1,2}$/.test(trimmed)) return null;

  const parts = trimmed.split(':').map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return null;

  let seconds: number;
  if (parts.length === 3) {
    seconds = parts[0]! * 3600 + parts[1]! * 60 + parts[2]!;
    if (parts[1]! > 59 || parts[2]! > 59) return null;
  } else {
    seconds = parts[0]! * 60 + parts[1]!;
    if (parts[1]! > 59) return null;
  }
  return seconds;
}

/** Pace `m:ss` mỗi km, cho chạy bộ. */
export function formatPace(secondsPerKm: number): string {
  if (!Number.isFinite(secondsPerKm) || secondsPerKm <= 0) return '--:--';
  const minutes = Math.floor(secondsPerKm / 60);
  const seconds = Math.round(secondsPerKm % 60);
  // Làm tròn 59,6 giây phải thành phút kế tiếp chứ không phải "m:60".
  if (seconds === 60) return `${minutes + 1}:00`;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/** Pace từ quãng đường (m) và thời gian (s), giây mỗi km. */
export function paceFromDistance(meters: number, seconds: number): number {
  if (meters <= 0) return 0;
  return seconds / (meters / 1000);
}

/** Tốc độ km/h, cho đạp xe. */
export function formatSpeed(meters: number, seconds: number): string {
  if (seconds <= 0) return '--';
  return `${((meters / 1000) / (seconds / 3600)).toFixed(1)} km/h`;
}

/** Hiển thị nhịp độ theo đúng quy ước của từng môn. */
export function formatTempo(mode: ActivityMode, meters: number, seconds: number): string {
  // Xe đạp nói chuyện bằng km/h, người đi bằng chân nói chuyện bằng phút/km.
  if (getProfile(mode).family === 'cycle') return formatSpeed(meters, seconds);
  return `${formatPace(paceFromDistance(meters, seconds))} /km`;
}

/**
 * Ghép ngày và giờ địa phương thành `Date`.
 *
 * Lưu toàn bộ thời gian nội bộ dưới dạng `Date` (vốn là UTC) và chỉ chuyển
 * sang giờ địa phương ở tầng giao diện — nếu người dùng ở Asia/Saigon nhập
 * "6 giờ sáng" thì phải chuyển đúng sang UTC trước khi ghi file.
 */
export function combineDateTime(dateText: string, timeText: string): Date | null {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateText.trim());
  const timeMatch = /^(\d{1,2}):(\d{2})$/.exec(timeText.trim());
  if (!dateMatch || !timeMatch) return null;

  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const hours = Number(timeMatch[1]);
  const minutes = Number(timeMatch[2]);

  // Kiểm tra miền giá trị: `new Date` âm thầm cuộn tràn ("25:99" thành ngày
  // hôm sau) thay vì báo lỗi, nên phải chặn ở đây.
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (hours > 23 || minutes > 59) return null;

  const date = new Date(year, month - 1, day, hours, minutes, 0, 0);
  if (Number.isNaN(date.getTime())) return null;
  // Ngày không tồn tại (31/02) bị cuộn sang tháng sau; bắt bằng cách so lại.
  if (date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return date;
}

/** `YYYY-MM-DD` theo giờ địa phương, cho input[type=date]. */
export function toDateInput(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** `HH:MM` theo giờ địa phương, cho input[type=time]. */
export function toTimeInput(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Nhịp độ có nằm trong khoảng hợp lý của môn không (theo hồ sơ môn). */
export function isPaceReasonable(mode: ActivityMode, secondsPerKm: number): boolean {
  if (!(secondsPerKm > 0)) return false;
  const [low, high] = getProfile(mode).reasonableSpeed;
  const speed = 1000 / secondsPerKm;
  // Sai số làm tròn ở biên (2:30/km nhập tay) không được tính là ngoài khoảng.
  return speed >= low * 0.999 && speed <= high * 1.001;
}

/**
 * Đọc pace gõ tay, giây mỗi km: "8:30", "8.30" hay "8,30" (phút:giây), hoặc
 * "8" (phút tròn). Giây phải dưới 60. Sai định dạng thì `null`.
 *
 * Sau dấu `.` hoặc `,` chỉ có một chữ số thì đó là chục giây — "8,3" là
 * "8,30" gõ dở (8:30), không phải 8:03. Sau dấu `:` thì vẫn là giây ("8:3").
 */
export function parsePace(text: string): number | null {
  const match = /^(\d{1,2})(?:([:.,])(\d{1,2}))?$/.exec(text.trim());
  if (!match) return null;
  const minutes = Number(match[1]);
  let seconds = 0;
  if (match[3] !== undefined) {
    seconds = Number(match[3]);
    if (match[2] !== ':' && match[3].length === 1) seconds *= 10;
  }
  if (seconds > 59) return null;
  const total = minutes * 60 + seconds;
  return total > 0 ? total : null;
}

/** Đọc tốc độ gõ tay, km/h: "18", "18.5", "18,5". Sai thì `null`. */
export function parseSpeedKmh(text: string): number | null {
  const value = Number(text.trim().replace(',', '.'));
  return text.trim() !== '' && Number.isFinite(value) && value > 0 ? value : null;
}
