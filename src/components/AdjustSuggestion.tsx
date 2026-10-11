import { LightBulbIcon, WrenchScrewdriverIcon } from '@heroicons/react/24/outline';
import type { Adjustment } from '../state/auto-adjust';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';

interface AdjustSuggestionProps {
  adjustment: Adjustment;
  busy: boolean;
  onApply: () => void;
}

/**
 * Đề xuất tự chỉnh thông số cho hợp lý. Liệt kê từng thay đổi trước khi bấm
 * — người dùng nhập những con số họ nhớ, không được đổi ngầm.
 */
export function AdjustSuggestion({ adjustment, busy, onApply }: AdjustSuggestionProps): React.JSX.Element {
  return (
    <Alert variant="info" role="status">
      <LightBulbIcon aria-hidden="true" />
      <AlertTitle>Thông số chưa khớp với tuyến đã vẽ</AlertTitle>
      <AlertDescription className="w-full">
        <p className="text-muted-foreground">Có thể tự điều chỉnh:</p>
        <ul className="list-disc space-y-0.5 pl-4">
          {adjustment.changes.map((change) => (
            <li key={change}>{change}</li>
          ))}
        </ul>
        <Button type="button" className="mt-2 w-full" disabled={busy} onClick={onApply}>
          <WrenchScrewdriverIcon aria-hidden="true" />
          Tự điều chỉnh và tạo lại
        </Button>
      </AlertDescription>
    </Alert>
  );
}
