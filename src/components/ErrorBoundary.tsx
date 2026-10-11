import { Component, type ErrorInfo, type ReactNode } from 'react';
import { ArrowPathIcon, ExclamationTriangleIcon, TrashIcon } from '@heroicons/react/24/outline';
import { clearSession } from '../state/store';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

/**
 * Chặn màn hình trắng khi giao diện sập.
 *
 * Nguyên nhân hay gặp nhất là phiên lưu trong localStorage không còn khớp
 * với phiên bản app — tải lại trang sẽ sập lại y như cũ, nên phải cho người
 * dùng nút xoá phiên ngay trên màn hình lỗi.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[ErrorBoundary]', error, info.componentStack);
  }

  private readonly handleClearSession = (): void => {
    if (typeof localStorage !== 'undefined') clearSession(localStorage);
    window.location.reload();
  };

  private readonly handleReload = (): void => {
    window.location.reload();
  };

  override render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="mx-auto my-12 max-w-xl px-4" role="alert">
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">
              <ExclamationTriangleIcon className="text-destructive size-6" aria-hidden="true" />
              Ứng dụng gặp lỗi
            </CardTitle>
            <CardDescription className="leading-relaxed">
              Giao diện không hiển thị được. Nếu tải lại trang vẫn lỗi, hãy xoá phiên làm việc đã
              lưu — tuyến và thông số đang nhập sẽ mất, nhưng ứng dụng sẽ mở lại bình thường.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <pre className="bg-destructive/5 text-destructive rounded-md border border-destructive/30 px-3 py-2.5 text-xs whitespace-pre-wrap">
              {error.message}
            </pre>
            <div className="flex flex-wrap gap-2">
              <Button type="button" onClick={this.handleClearSession}>
                <TrashIcon aria-hidden="true" />
                Xoá phiên
              </Button>
              <Button type="button" variant="outline" onClick={this.handleReload}>
                <ArrowPathIcon aria-hidden="true" />
                Tải lại trang
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }
}
