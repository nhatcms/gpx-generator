import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowPathIcon, MapPinIcon } from '@heroicons/react/24/outline';
import { REGIONS, fetchParks, suggestedParks, type Park } from '../services/places';
import type { ActivityMode, GeoPoint } from '../core/types';
import { REGION_CENTERS } from '../data/region-centers';
import { PLACE_KIND_LABELS } from '../services/places/overpass';
import { SearchSelect, foldVietnamese, type SearchSelectOption } from './SearchSelect';
import { FieldHint } from './FormField';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

interface PlacePickerProps {
  /** Môn đang chọn — để xếp địa điểm hợp môn lên trước. */
  mode?: ActivityMode;
  /**
   * Khu vực đổi — đưa bản đồ tới trung tâm khu vực. `initial`: lần báo đầu
   * tiên lúc mở app (khu vực nhớ từ lần trước), không phải người dùng vừa chọn.
   */
  onRegionFocus?: (center: GeoPoint, initial: boolean) => void;
  /** Người dùng chọn một địa điểm — bay tới đó và dựng vòng chạy ở đó. */
  onPick: (park: Park) => void;
  /** Vẽ lại vòng ở địa điểm đang chọn, với điểm xuất phát/chiều chạy khác. */
  onRedraw: () => void;
  /** Đang tìm đường — khoá nút vẽ lại. */
  busy: boolean;
}

const REGION_STORAGE_KEY = 'gpx-gen.region';

/** Khu vực mặc định khi người dùng chưa chọn lần nào. */
const DEFAULT_REGION_ID = REGIONS.find((r) => r.name === 'Thành phố Hà Nội')?.id ?? REGIONS[0]?.id ?? null;

/** Khu vực đã chọn lần trước; localStorage có thể bị chặn nên bọc try/catch. */
function rememberedRegion(): number | null {
  try {
    const value = Number(localStorage.getItem(REGION_STORAGE_KEY));
    if (REGIONS.some((r) => r.id === value)) return value;
  } catch {
    // Không đọc được thì dùng mặc định.
  }
  return DEFAULT_REGION_ID;
}

function rememberRegion(id: number): void {
  try {
    localStorage.setItem(REGION_STORAGE_KEY, String(id));
  } catch {
    // Không lưu được thì lần sau về mặc định — không ảnh hưởng gì khác.
  }
}

/** Trung tâm hành chính của khu vực, nếu có trong bảng. */
function regionCenter(id: number | null): GeoPoint | undefined {
  const name = REGIONS.find((r) => r.id === id)?.name;
  return name ? REGION_CENTERS[name] : undefined;
}

const REGION_OPTIONS: SearchSelectOption[] = REGIONS.map((r) => ({
  value: String(r.id),
  label: r.name,
}));

/**
 * Chọn khu vực rồi chọn công viên trong khu vực đó. Chọn xong bản đồ khớp vào
 * công viên — bấm "Tự vẽ tuyến" ngay sau đó là được một vòng trong công viên.
 */
export function PlacePicker({ mode, onRegionFocus, onPick, onRedraw, busy }: PlacePickerProps): React.JSX.Element {
  const [regionId, setRegionId] = useState<number | null>(rememberedRegion);

  // Mở app: bản đồ về đúng khu vực đang chọn thay vì toạ độ mặc định.
  const initialRegionRef = useRef(regionId);
  const onRegionFocusRef = useRef(onRegionFocus);
  onRegionFocusRef.current = onRegionFocus;
  useEffect(() => {
    const center = regionCenter(initialRegionRef.current);
    if (center) onRegionFocusRef.current?.(center, true);
  }, []);
  const [parks, setParks] = useState<Park[]>([]);
  const [status, setStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setParks([]);
    setSelected(null);
    setError(null);
    if (regionId === null) {
      setStatus('idle');
      return;
    }
    const controller = new AbortController();
    setStatus('loading');
    fetchParks(regionId, controller.signal)
      .then((list) => {
        setParks(list);
        setStatus('idle');
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError((err as Error).message);
        setStatus('error');
      });
    return () => controller.abort();
  }, [regionId, attempt]);

  // Gợi ý soạn tay (src/data/locations.json) có ngay; địa điểm OSM nối sau,
  // bỏ chỗ trùng với gợi ý.
  const suggested = useMemo(() => (regionId === null ? [] : suggestedParks(regionId, mode)), [regionId, mode]);
  const places = useMemo(() => {
    const taken = new Set(suggested.map((p) => p.id));
    const names = new Set(suggested.map((p) => foldVietnamese(p.name)));
    return [...suggested, ...parks.filter((p) => !taken.has(p.id) && !names.has(foldVietnamese(p.name)))];
  }, [suggested, parks]);

  const parkOptions = useMemo<SearchSelectOption[]>(
    () =>
      places.map((p) => {
        // Chỉ hiện tên; loại địa điểm, phường/quận vẫn tìm được.
        const keywords = [PLACE_KIND_LABELS[p.kind], p.locality ?? '', ...(p.aliases ?? [])].join(' ');
        return { value: p.id, label: p.name, keywords };
      }),
    [places],
  );

  const handleRegion = (value: string): void => {
    const id = Number(value);
    setRegionId(id);
    rememberRegion(id);
    const center = regionCenter(id);
    if (center) onRegionFocus?.(center, false);
  };

  const handlePark = (id: string): void => {
    setSelected(id);
    const park = places.find((p) => p.id === id);
    if (park) onPick(park);
  };

  return (
    <Card aria-label="Chọn khu vực và công viên">
      <CardHeader>
        <CardTitle>
          <MapPinIcon className="text-primary size-5" aria-hidden="true" />
          Chọn địa điểm
        </CardTitle>      </CardHeader>
      <CardContent className="grid grid-cols-[minmax(0,1fr)] gap-4">
        <SearchSelect
          label="Khu vực"
          options={REGION_OPTIONS}
          value={regionId === null ? null : String(regionId)}
          onChange={handleRegion}
          placeholder="— Chọn tỉnh/thành —"
          searchPlaceholder="Tìm tỉnh/thành"
        />

        {regionId !== null && (
          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
            <SearchSelect
              label="Nơi chạy bộ, đạp xe trong khu vực"
              options={parkOptions}
              value={selected}
              onChange={handlePark}
              disabled={places.length === 0}
              placeholder={
                places.length > 0
                  ? `Chọn trong ${places.length} địa điểm`
                  : status === 'loading'
                    ? 'Đang tải danh sách địa điểm…'
                    : 'Không có địa điểm'
              }
              searchPlaceholder="Tìm công viên, hồ, sân vận động…"
            />
            {status === 'loading' && (
              <FieldHint role="status" className="flex items-center gap-1.5">
                <ArrowPathIcon className="size-3.5 animate-spin" aria-hidden="true" />
                Đang tải thêm địa điểm từ OpenStreetMap — lần đầu mỗi khu vực có thể mất vài chục giây.
              </FieldHint>
            )}
            {status === 'error' && (
              <div className="text-warning text-xs" role="alert">
                {suggested.length > 0 ? `Chưa tải được thêm địa điểm từ OpenStreetMap: ${error}` : error}{' '}
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  className="h-auto p-0 text-xs"
                  onClick={() => setAttempt((n) => n + 1)}
                >
                  Thử lại
                </Button>
              </div>
            )}
            {status === 'idle' && places.length === 0 && (
              <FieldHint>Không tìm thấy công viên, hồ hay sân vận động có tên trong khu vực này.</FieldHint>
            )}
            {selected && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="h-auto min-h-8 w-full py-1.5 whitespace-normal"
                disabled={busy}
                onClick={onRedraw}
              >
                <ArrowPathIcon aria-hidden="true" />
                Vẽ lại vòng khác (đổi điểm xuất phát, chiều chạy)
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
