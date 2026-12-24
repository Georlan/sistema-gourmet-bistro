import React from 'react';
import clsx from 'clsx';
import { LucideIcon } from 'lucide-react';
import { KomaCompactEmptyState } from './KomaCompactEmptyState';

export interface KomaEmptyStateProps {
  icon?: LucideIcon | React.ReactNode;
  title: string;
  titleAs?: 'h4' | 'p';
  description?: string;
  action?: React.ReactNode | {
    label: string;
    onClick: () => void;
    icon?: LucideIcon;
    variant?: 'primary' | 'secondary';
  };
  variant?: 'panel' | 'inline' | 'compact' | 'action';
  className?: string;
}

export const KomaEmptyState: React.FC<KomaEmptyStateProps> = ({
  icon,
  title,
  titleAs: Title = 'h4',
  description,
  action,
  variant = 'panel',
  className,
}) => {
  const isInline = variant === 'inline';
  const isCompact = variant === 'compact';

  const renderIcon = () => {
    if (!icon) return null;
    if (React.isValidElement(icon)) {
      return (
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-koma-border bg-koma-raised text-koma-muted mb-2">
          {icon}
        </div>
      );
    }
    const IconComponent = icon as LucideIcon;
    return (
      <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-koma-border bg-koma-raised text-koma-muted mb-2 shadow-xs">
        <IconComponent size={22} className="text-koma-muted" />
      </div>
    );
  };

  const renderAction = () => {
    if (!action) return null;
    if (React.isValidElement(action)) return action;
    const actionObj = action as {
      label: string;
      onClick: () => void;
      icon?: LucideIcon;
      variant?: 'primary' | 'secondary';
    };
    const ActionIcon = actionObj.icon;
    const isPrimary = actionObj.variant !== 'secondary';

    return (
      <button
        type="button"
        onClick={actionObj.onClick}
        className={clsx(
          variant === 'action' ? 'inline-flex min-h-11 items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold' : 'mt-3 inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold uppercase tracking-wider transition-all cursor-pointer shadow-xs',
          isPrimary ? (variant === 'action' ? 'koma-btn-primary' : 'koma-btn-success') : 'koma-btn-secondary'
        )}
      >
        {ActionIcon && <ActionIcon size={14} aria-hidden="true" />}
        <span>{actionObj.label}</span>
      </button>
    );
  };

  if (variant === 'action') {
    const Icon = typeof icon === 'function' || (icon && !React.isValidElement(icon)) ? icon as LucideIcon : null;
    return <div className={clsx('flex flex-col gap-4 rounded-xl bg-koma-raised p-4 sm:flex-row sm:items-center sm:justify-between', className)}>
      <div className="flex min-w-0 items-center gap-3">
        {Icon ? <Icon size={24} aria-hidden="true" className="shrink-0 text-koma-muted" /> : React.isValidElement(icon) ? icon : null}
        <div><Title className="text-sm font-semibold text-koma-foreground">{title}</Title>{description && <p className="mt-1 max-w-prose text-sm text-koma-muted">{description}</p>}</div>
      </div>
      <div className="shrink-0">{renderAction()}</div>
    </div>;
  }

  if (isCompact) {
    const Icon = typeof icon === 'function' || (icon && !React.isValidElement(icon)) ? icon as LucideIcon : null;
    return <KomaCompactEmptyState title={title} titleAs={Title} description={description} action={renderAction()}
      icon={Icon ? <Icon size={22} /> : React.isValidElement(icon) ? icon : null} className={className} />;
  }

  if (isInline) {
    return (
      <div className={clsx('py-8 px-4 text-center space-y-1', className)}>
        <p className="text-xs font-bold text-koma-foreground">{title}</p>
        {description && <p className="text-[11px] text-koma-muted max-w-md mx-auto">{description}</p>}
        {renderAction()}
      </div>
    );
  }

  return (
    <div
      className={clsx(
        'flex flex-col items-center justify-center text-center mx-auto transition-all',
        'bg-koma-panel border border-koma-border rounded-3xl p-8 sm:p-12 space-y-2.5 max-w-lg shadow-xs my-4',
        className
      )}
    >
      {renderIcon()}
      <Title className="font-serif font-bold text-sm sm:text-base text-koma-foreground leading-snug">
        {title}
      </Title>
      {description && (
        <p className="text-xs text-koma-muted leading-relaxed max-w-sm font-medium">
          {description}
        </p>
      )}
      {renderAction()}
    </div>
  );
};
