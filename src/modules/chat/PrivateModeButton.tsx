import { VenetianMask } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Tooltip } from '@/shared/ui';
import { cn } from '@/shared/utils';

type PrivateModeButtonProps = {
  isPrivate: boolean;
  /** Absent once the chat has started, or when its model is always private: the mode is fixed then. */
  onToggle?: () => void;
};

/** Fork: rendered by ChatInterface into the workspace header, at the top right, to keep a chat out of Hemilake. */
export default function PrivateModeButton({ isPrivate, onToggle }: PrivateModeButtonProps) {
  const { t } = useTranslation('chat');
  const label = t('privateMode.label', { defaultValue: 'Private mode' });
  const hint = isPrivate
    ? t('privateMode.on', { defaultValue: 'Private mode: Hemilake does not record this chat or add context to it. It stays in your Studio list.' })
    : t('privateMode.off', { defaultValue: 'Private mode: start this chat without Hemilake recording it' });

  return (
    <Tooltip content={hint} position="bottom" className="max-w-64 whitespace-normal">
      <button
        type="button"
        onClick={onToggle}
        aria-disabled={!onToggle}
        aria-pressed={isPrivate}
        aria-label={label}
        className={cn(
          'flex h-8 items-center gap-1.5 rounded-md px-2 text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-primary/60',
          isPrivate ? 'bg-foreground text-background' : 'text-muted-foreground hover:bg-accent hover:text-foreground',
          !onToggle && 'cursor-default',
        )}
      >
        <VenetianMask className="h-4 w-4" aria-hidden />
        {isPrivate && <span>{t('privateMode.badge', { defaultValue: 'Private' })}</span>}
      </button>
    </Tooltip>
  );
}
