import { InformationCircleIcon } from '@heroicons/react/24/outline';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

interface InfoTipProps {
  /** Nội dung giải thích, hiện khi rê chuột hoặc tab tới icon. */
  children: React.ReactNode;
}

/** Icon chữ i cạnh nhãn trường, kèm chú thích hiện khi rê chuột hoặc focus. */
export function InfoTip({ children }: InfoTipProps): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label="Giải thích"
          className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 inline-flex size-4 cursor-help rounded-full outline-none focus-visible:ring-[3px]"
        >
          <InformationCircleIcon className="size-4" aria-hidden="true" />
        </button>
      </TooltipTrigger>
      <TooltipContent>{children}</TooltipContent>
    </Tooltip>
  );
}
