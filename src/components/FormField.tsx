import { useId } from 'react';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';

interface FormFieldProps {
  label: React.ReactNode;
  /** Phần tử nằm bên phải nhãn (nút gợi ý, giá trị hiện tại…). */
  aside?: React.ReactNode;
  /** Chú thích mờ bên dưới ô nhập. */
  hint?: React.ReactNode;
  className?: string;
  /** Nhận id để gắn vào ô nhập — nhãn trỏ tới đúng ô đó. */
  children: (id: string) => React.ReactNode;
}

/** Nhãn + ô nhập + chú thích, xếp dọc theo nhịp chung của form. */
export function FormField({ label, aside, hint, className, children }: FormFieldProps): React.JSX.Element {
  const id = useId();
  return (
    <div className={cn('grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2', className)}>
      <div className="flex min-h-4 flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <Label htmlFor={id}>{label}</Label>
        {aside}
      </div>
      {children(id)}
      {hint && <FieldHint>{hint}</FieldHint>}
    </div>
  );
}

export function FieldHint({ className, ...props }: React.ComponentProps<'p'>): React.JSX.Element {
  return <p className={cn('text-muted-foreground text-xs leading-relaxed', className)} {...props} />;
}
