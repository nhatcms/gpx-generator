import regionsData from '../../data/regions.json';
import type { Park, Region } from './overpass';
import type { ParkOutline } from '../../core/park-loop';
import type { ActivityMode } from '../../core/types';
import { locationsInRegion, locationToPark } from './locations';

export type { Park, Region } from './overpass';

/**
 * Tỉnh/thành Việt Nam, đóng gói sẵn từ OSM (`npm run places:regions` để cập
 * nhật) — ô chọn khu vực không phải chờ mạng.
 */
export const REGIONS: readonly Region[] = regionsData as Region[];

async function errorFrom(response: Response): Promise<Error> {
  const body = (await response.json().catch(() => null)) as unknown;
  const message =
    body && typeof body === 'object' && 'error' in body ? String(body.error) : `Mã lỗi ${response.status}`;
  return new Error(message);
}

/**
 * Địa điểm gợi ý của một khu vực, từ danh sách soạn tay
 * (`src/data/locations.json`) — có ngay, không cần mạng. Hợp `mode` xếp trước.
 */
export function suggestedParks(regionId: number, mode?: ActivityMode): Park[] {
  const region = REGIONS.find((r) => r.id === regionId);
  return region ? locationsInRegion(region, mode).map(locationToPark) : [];
}

/**
 * Công viên, hồ, sân vận động có tên trên OpenStreetMap trong một khu vực,
 * lớn trước — hỏi Overpass qua dev server (`/api/places`): lần đầu một khu
 * vực có thể mất 10–30 giây, sau đó lấy từ cache.
 */
export async function fetchParks(regionId: number, signal?: AbortSignal): Promise<Park[]> {
  const response = await fetch(`/api/places/parks?region=${regionId}`, signal ? { signal } : {});
  if (!response.ok) throw await errorFrom(response);
  const body = (await response.json().catch(() => null)) as unknown;
  return Array.isArray(body) ? (body as Park[]) : [];
}

/** Ranh giới, cổng và mặt nước của một địa điểm, qua dev server. */
export async function fetchParkOutline(id: string, signal?: AbortSignal): Promise<ParkOutline> {
  const response = await fetch(`/api/places/park?id=${encodeURIComponent(id)}`, signal ? { signal } : {});
  if (!response.ok) throw await errorFrom(response);
  return (await response.json()) as ParkOutline;
}
