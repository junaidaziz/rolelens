'use client';

import { AlertTriangle, Check, CircleDashed, Loader2, Minus, X } from 'lucide-react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import type { Verdict } from '@rolelens/shared';
import { SCORE_WORD, VERDICT_LABEL, scoreTone } from '@/lib/format';

export const cx = (...parts: (string | false | null | undefined)[]) =>
  parts.filter(Boolean).join(' ');

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md';
  busy?: boolean;
};

const VARIANT = {
  primary: 'bg-accent text-accent-ink hover:opacity-90',
  secondary: 'border border-line bg-surface text-ink hover:bg-sunken',
  ghost: 'text-muted hover:bg-sunken hover:text-ink',
  danger: 'border border-line bg-surface text-missing hover:bg-missing-soft',
};

export function Button({
  variant = 'secondary',
  size = 'md',
  busy,
  className,
  children,
  disabled,
  ...rest
}: ButtonProps) {
  return (
    <button
      type="button"
      disabled={disabled || busy}
      className={cx(
        'inline-flex items-center justify-center gap-2 rounded-lg font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50',
        size === 'sm' ? 'px-2.5 py-1.5 text-sm' : 'px-4 py-2 text-sm',
        VARIANT[variant],
        className,
      )}
      {...rest}
    >
      {busy && <Loader2 aria-hidden className="h-4 w-4 animate-spin" />}
      {children}
    </button>
  );
}

const VERDICT_STYLE: Record<Verdict, string> = {
  met: 'bg-met-soft text-met',
  partial: 'bg-partial-soft text-partial',
  missing: 'bg-missing-soft text-missing',
};
const VERDICT_ICON = { met: Check, partial: Minus, missing: X };

/** Verdicts are always icon + word + colour, never colour alone. */
export function VerdictChip({ verdict }: { verdict: Verdict }) {
  const Icon = VERDICT_ICON[verdict];
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold',
        VERDICT_STYLE[verdict],
      )}
    >
      <Icon aria-hidden className="h-3.5 w-3.5" strokeWidth={3} />
      {VERDICT_LABEL[verdict]}
    </span>
  );
}

const TONE_COLOR = {
  strong: 'var(--met)',
  medium: 'var(--partial)',
  weak: 'var(--missing)',
  none: 'var(--line)',
};

/** A score from 0 to 100 as a ring, with the number and a word inside or beside it. */
export function ScoreRing({ score, size = 64 }: { score: number | null; size?: number }) {
  const tone = scoreTone(score);
  const stroke = size >= 80 ? 8 : 6;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const label =
    score === null
      ? 'No score available'
      : `Fit score ${score} out of 100, ${SCORE_WORD[tone].toLowerCase()}`;
  return (
    <div
      role="img"
      aria-label={label}
      className="relative shrink-0"
      style={{ width: size, height: size }}
    >
      <svg width={size} height={size} className="-rotate-90">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="var(--line)"
          strokeWidth={stroke}
        />
        {score !== null && (
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke={TONE_COLOR[tone]}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={circumference * (1 - score / 100)}
            style={{ transition: 'stroke-dashoffset 600ms ease' }}
          />
        )}
      </svg>
      <span
        aria-hidden
        className={cx(
          'absolute inset-0 flex items-center justify-center font-semibold tabular-nums',
          size >= 80 ? 'text-2xl' : 'text-base',
        )}
      >
        {score ?? '-'}
      </span>
    </div>
  );
}

export function Spinner({ label }: { label: string }) {
  return (
    <span role="status" className="inline-flex items-center gap-2 text-sm text-muted">
      <Loader2 aria-hidden className="h-4 w-4 animate-spin" />
      {label}
    </span>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cx('animate-pulse rounded-lg bg-sunken', className)} />;
}

export function Notice({
  tone = 'info',
  children,
}: {
  tone?: 'info' | 'warning' | 'error';
  children: ReactNode;
}) {
  const style =
    tone === 'error'
      ? 'bg-missing-soft text-missing'
      : tone === 'warning'
        ? 'bg-partial-soft text-partial'
        : 'bg-accent-soft text-accent';
  const Icon = tone === 'info' ? CircleDashed : AlertTriangle;
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={cx('flex items-start gap-2 rounded-lg px-3 py-2 text-sm', style)}
    >
      <Icon aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-line px-6 py-10 text-center">
      <p className="font-medium">{title}</p>
      {children && <div className="max-w-sm text-sm text-muted">{children}</div>}
    </div>
  );
}
