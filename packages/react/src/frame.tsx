import type { QuerySpec } from '@dbx-widgets/core';
import { useMemo, type CSSProperties, type ReactNode } from 'react';
import { useDbxStylesEnabled } from './context.js';
import { useDbxStyles } from './styles.js';

export interface CommonProps {
  /** Card heading. */
  heading?: string;
  /** "light" (default), "dark", or "auto" (follows prefers-color-scheme). */
  theme?: 'light' | 'dark' | 'auto';
  locale?: string;
  currency?: string;
  className?: string;
  style?: CSSProperties;
}

export interface FrameProps extends CommonProps {
  busy?: boolean;
  children?: ReactNode;
  testId?: string;
  showHeading?: boolean;
}

/** Card wrapper shared by every component; injects styles once. */
export function Frame({ heading, theme, className, style, busy, children, testId, showHeading = true }: FrameProps) {
  useDbxStyles(useDbxStylesEnabled());
  return (
    <div
      className={`dbx-root${className ? ` ${className}` : ''}`}
      style={style}
      data-theme={theme ?? 'light'}
      aria-busy={busy ? 'true' : 'false'}
      aria-live="polite"
      data-testid={testId}
    >
      {showHeading && heading ? <h3 className="dbx-heading">{heading}</h3> : null}
      <div className="dbx-content">{children}</div>
    </div>
  );
}

export function StateMessage({ kind, children }: { kind: 'loading' | 'error' | 'empty'; children: ReactNode }) {
  return (
    <div className={`dbx-state dbx-${kind}`} role={kind === 'error' ? 'alert' : undefined}>
      {children}
    </div>
  );
}

/** Build a spec with a builder that may throw on bad configuration; returns the error instead of throwing. */
export function useSpec<T>(build: () => T, deps: unknown[]): { value: T | null; error: Error | null } {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => {
    try {
      return { value: build(), error: null };
    } catch (err) {
      return { value: null, error: err instanceof Error ? err : new Error(String(err)) };
    }
  }, [JSON.stringify(deps)]);
}

export type SpecOrNull = QuerySpec | null;
