import React from 'react';
import { cn } from '@/lib/utils';

/**
 * A settings section headed by a gray bar (Event Settings, Accessibility,
 * Image Source on the management pages).
 */
export const SECTION_BAR_CLASS = 'bg-stone-700 text-stone-50';

/** The Save buttons match the section bars rather than the darker default. */
export const SECTION_SAVE_BUTTON_CLASS = 'bg-stone-700 text-stone-50 hover:bg-stone-600';

interface SectionPanelProps {
  title: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  bodyClassName?: string;
  /** Larger bar for a page's main section; the default suits nested boxes. */
  size?: 'default' | 'large';
}

export const SectionPanel: React.FC<SectionPanelProps> = ({
  title,
  children,
  className,
  bodyClassName,
  size = 'default',
}) => (
  <section className={cn('overflow-hidden rounded-lg border bg-card', className)}>
    <h3
      className={cn(
        SECTION_BAR_CLASS,
        size === 'large' ? 'px-4 py-2.5 text-base font-medium' : 'px-3 py-1.5 text-sm font-medium',
      )}
    >
      {title}
    </h3>
    <div className={cn(size === 'large' ? 'p-4' : 'p-3', bodyClassName)}>{children}</div>
  </section>
);
