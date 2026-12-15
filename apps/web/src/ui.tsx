import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { type ApiError, api, type Verdict } from './api.ts';

export const VERDICT_WORD: Record<Verdict, string> = {
  PASS: 'Passed',
  HOLD: 'Held for review',
  STOP: 'Stopped',
};

/** Shape carries meaning without color: PASS circle, HOLD triangle, STOP octagon. */
export function VerdictIcon({ verdict, size = 14 }: { verdict: Verdict; size?: number }) {
  return (
    <svg
      className="vicon"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      aria-hidden="true"
      data-shape={verdict}
    >
      {verdict === 'PASS' && (
        <circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeWidth="2" />
      )}
      {verdict === 'HOLD' && (
        <path
          d="M8 1.8 14.8 14H1.2z"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinejoin="round"
        />
      )}
      {verdict === 'STOP' && <path d="M5.3 1h5.4L15 5.3v5.4L10.7 15H5.3L1 10.7V5.3z" fill="currentColor" />}
      {verdict === 'STOP' && <rect x="4" y="7" width="8" height="2" fill="var(--bg)" />}
    </svg>
  );
}

export function VerdictStamp({
  verdict,
  size = 'md',
  animate = false,
}: {
  verdict: Verdict;
  size?: 'sm' | 'md' | 'lg';
  animate?: boolean;
}) {
  return (
    <span
      className={`stamp stamp--${size} v-${verdict}${animate ? ' stamp--thunk' : ''}`}
      role="img"
      aria-label={`Verdict: ${verdict} (${VERDICT_WORD[verdict]})`}
    >
      <VerdictIcon verdict={verdict} size={size === 'lg' ? 20 : size === 'sm' ? 11 : 14} />
      <span aria-hidden="true">{verdict}</span>
    </span>
  );
}

/** "slopstop" with the o in "stop" drawn as an octagon. */
export function Wordmark({ size = 20 }: { size?: number }) {
  const o = size * 0.56;
  return (
    <span className="wordmark" style={{ fontSize: size }} aria-label="slopstop" role="img">
      <span aria-hidden="true">slopst</span>
      <svg aria-hidden="true" width={o} height={o} viewBox="0 0 16 16" className="wordmark__o">
        <path d="M5.3 1h5.4L15 5.3v5.4L10.7 15H5.3L1 10.7V5.3z" fill="var(--stop)" />
        <rect x="4" y="7" width="8" height="2" fill="var(--bg)" />
      </svg>
      <span aria-hidden="true">p</span>
    </span>
  );
}

export function CopyButton({
  text,
  label = 'Copy',
  className = '',
}: {
  text: string;
  label?: string;
  className?: string;
}) {
  const [state, setState] = useState<'idle' | 'ok' | 'err'>('idle');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState('ok');
    } catch {
      setState('err');
    }
    setTimeout(() => setState('idle'), 1600);
  };
  return (
    <button type="button" className={`btn btn--ghost btn--sm ${className}`} onClick={copy} aria-live="polite">
      {state === 'ok' ? 'Copied' : state === 'err' ? 'Copy failed' : label}
    </button>
  );
}

export function CommandLine({ command }: { command: string }) {
  return (
    <div className="cmdline">
      <code>
        <span className="cmdline__prompt" aria-hidden="true">
          ${' '}
        </span>
        {command}
      </code>
      <CopyButton text={command} />
    </div>
  );
}

export function Banner({
  tone = 'hold',
  title,
  children,
  onDismiss,
  action,
}: {
  tone?: 'hold' | 'stop' | 'info';
  title: ReactNode;
  children?: ReactNode;
  onDismiss?: () => void;
  action?: ReactNode;
}) {
  return (
    <div className={`banner banner--${tone}`} role={tone === 'stop' ? 'alert' : 'status'}>
      <div className="banner__body">
        <strong>{title}</strong>
        {children && <div className="banner__text">{children}</div>}
      </div>
      {action}
      {onDismiss && (
        <button type="button" className="btn btn--ghost btn--sm" onClick={onDismiss} aria-label="Dismiss">
          Dismiss
        </button>
      )}
    </div>
  );
}

export function ErrorBanner({ error, onRetry }: { error: ApiError | Error; onRetry?: () => void }) {
  const code = 'code' in error ? (error as ApiError).code : 'ERROR';
  return (
    <Banner
      tone="stop"
      title={<span className="mono">{code}</span>}
      action={
        onRetry && (
          <button type="button" className="btn btn--sm" onClick={onRetry}>
            Retry
          </button>
        )
      }
    >
      {error.message}
    </Banner>
  );
}

export function fmtNum(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  const a = Math.abs(n);
  if (a >= 1e9) return `${+(n / 1e9).toFixed(1)}B`;
  if (a >= 1e6) return `${+(n / 1e6).toFixed(1)}M`;
  if (a >= 1e4) return `${+(n / 1e3).toFixed(1)}k`;
  return n.toLocaleString('en-US');
}

export const pct = (x: unknown) => (typeof x === 'number' ? `${+(x * 100).toFixed(1)}%` : '—');

export function fmtTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

export function Skeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div aria-hidden="true">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="skeleton-row">
          <span className="sk sk--time" />
          <span className="sk sk--text" style={{ width: `${45 + ((i * 17) % 40)}%` }} />
          <span className="sk sk--stamp" />
        </div>
      ))}
    </div>
  );
}

/** Fetch-on-mount with reload. Keeps the last good data while reloading. */
export function useApi<T>(path: string | null) {
  const [state, setState] = useState<{ data?: T; error?: ApiError; loading: boolean }>({ loading: !!path });
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!path) return;
    const ac = new AbortController();
    setState((s) => ({ ...s, loading: true, error: undefined }));
    api<T>(path, { signal: ac.signal }).then(
      (data) => setState({ data, loading: false }),
      (error) => {
        if (error?.name !== 'AbortError') setState((s) => ({ ...s, error, loading: false }));
      },
    );
    return () => ac.abort();
  }, [path, n]);
  return { ...state, reload: useCallback(() => setN((x) => x + 1), []) };
}

/** Render `backticked` spans of catalog text as inline code. */
export function Ticks({ text }: { text: string }) {
  return (
    <>
      {text.split(/`([^`]+)`/).map((part, i) =>
        i % 2 ? (
          <code key={i} className="code-inline">
            {part}
          </code>
        ) : (
          part
        ),
      )}
    </>
  );
}
