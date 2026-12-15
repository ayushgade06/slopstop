import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type ApiError, api, type EventRow, type Health, type Stats, type Verdict } from '../api.ts';
import { Detail } from '../Detail.tsx';
import { Link, navigate } from '../router.tsx';
import { CommandLine, ErrorBanner, fmtTime, Skeleton, useApi, VerdictIcon, VerdictStamp } from '../ui.tsx';

type Filter = 'ALL' | Verdict;
const PAGE = 50;

const AGENT: Record<string, string> = {
  'claude-code': 'Claude Code',
  shim: 'Shim',
  cli: 'CLI',
  playground: 'Playground',
  cursor: 'Cursor',
};

function AgentGlyph({ agent }: { agent: string }) {
  // Tiny monochrome marks; the label next to them carries the meaning.
  const d =
    agent === 'claude-code'
      ? 'M8 1.5 9.6 6.4 14.5 8 9.6 9.6 8 14.5 6.4 9.6 1.5 8 6.4 6.4z'
      : agent === 'shim'
        ? 'M2 4h12v8H2zM5 7l2 1.5L5 10M8.5 10.5H11'
        : agent === 'playground'
          ? 'M3 3h10v10H3zM6 6h4v4H6z'
          : 'M2 4l4 4-4 4M8 12h6';
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true" className="agent-glyph">
      <path
        d={d}
        fill={agent === 'claude-code' ? 'currentColor' : 'none'}
        stroke="currentColor"
        strokeWidth="1.5"
      />
    </svg>
  );
}

export function FlightRecorder({ health, eventId }: { health?: Health; eventId: number | null }) {
  const [filter, setFilter] = useState<Filter>('ALL');
  const [events, setEvents] = useState<EventRow[]>([]);
  const [nextBefore, setNextBefore] = useState<number | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [fresh, setFresh] = useState<Set<number>>(new Set());
  const [live, setLive] = useState<'connecting' | 'live' | 'reconnecting'>('connecting');
  const [announce, setAnnounce] = useState({ polite: '', assertive: '' });
  const [extra, setExtra] = useState<EventRow | null>(null);
  const stats = useApi<Stats>('/api/stats?since=24h');
  const listRef = useRef<HTMLOListElement>(null);
  const filterRef = useRef(filter);
  filterRef.current = filter;

  const load = useCallback(async (f: Filter) => {
    setLoading(true);
    setError(null);
    try {
      const r = await api<{ events: EventRow[]; nextBefore: number | null }>(
        `/api/events?limit=${PAGE}${f === 'ALL' ? '' : `&verdict=${f}`}`,
      );
      setEvents(r.events);
      setNextBefore(r.nextBefore);
      setHasMore(r.events.length === PAGE);
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load(filter);
  }, [filter, load]);

  const loadMore = async () => {
    if (!nextBefore) return;
    setLoadingMore(true);
    try {
      const r = await api<{ events: EventRow[]; nextBefore: number | null }>(
        `/api/events?limit=${PAGE}&before=${nextBefore}${filter === 'ALL' ? '' : `&verdict=${filter}`}`,
      );
      setEvents((cur) => [...cur, ...r.events.filter((e) => !cur.some((c) => c.id === e.id))]);
      setNextBefore(r.nextBefore);
      setHasMore(r.events.length === PAGE);
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setLoadingMore(false);
    }
  };

  // Live stream. The server ignores Last-Event-ID, so reconnect manually with ?after=<last seen id>.
  const statsTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const reloadStats = stats.reload;
  useEffect(() => {
    if (typeof EventSource === 'undefined') return;
    let es: EventSource;
    let lastSeen: number | null = null;
    let retry: ReturnType<typeof setTimeout>;
    const connect = () => {
      es = new EventSource(`/api/events/stream${lastSeen != null ? `?after=${lastSeen}` : ''}`);
      es.onopen = () => setLive('live');
      es.onerror = () => {
        setLive('reconnecting');
        es.close();
        retry = setTimeout(connect, 2000);
      };
      es.addEventListener('hello', (m) => {
        if (lastSeen == null) lastSeen = Number(JSON.parse((m as MessageEvent).data).last) || 0;
      });
      es.addEventListener('decision', (m) => {
        const row = JSON.parse((m as MessageEvent).data) as EventRow;
        lastSeen = Math.max(lastSeen ?? 0, row.id);
        const f = filterRef.current;
        if (f === 'ALL' || f === row.verdict) {
          setEvents((cur) => (cur.some((c) => c.id === row.id) ? cur : [row, ...cur]));
          setFresh((s) => new Set(s).add(row.id));
        }
        const text = `${row.verdict}: ${row.human_message ?? row.action_summary}`;
        setAnnounce(
          row.verdict === 'STOP' ? { polite: '', assertive: text } : { polite: text, assertive: '' },
        );
        clearTimeout(statsTimer.current);
        statsTimer.current = setTimeout(reloadStats, 300);
      });
      es.addEventListener('update', (m) => {
        const row = JSON.parse((m as MessageEvent).data) as EventRow;
        setEvents((cur) => cur.map((c) => (c.id === row.id ? row : c)));
        setExtra((x) => (x?.id === row.id ? row : x));
      });
    };
    connect();
    return () => {
      es.close();
      clearTimeout(retry);
      clearTimeout(statsTimer.current);
    };
  }, [reloadStats]);

  const selectedId = eventId ?? events[0]?.id ?? null;
  const selected = useMemo(
    () => events.find((e) => e.id === selectedId) ?? (extra?.id === selectedId ? extra : null),
    [events, extra, selectedId],
  );

  // Deep link to an event that isn't in the loaded page.
  useEffect(() => {
    if (eventId == null || loading || events.some((e) => e.id === eventId) || extra?.id === eventId) return;
    api<EventRow>(`/api/events/${eventId}`).then(setExtra, () => setExtra(null));
  }, [eventId, loading, events, extra]);

  const [openedByKey, setOpenedByKey] = useState(false);
  // Keyboard activation (Enter/Space reports detail === 0) moves focus into the detail; mouse clicks keep it on the list.
  const open = (id: number, byKey: boolean) => {
    setOpenedByKey(byKey);
    navigate(`/events/${id}`);
  };
  const onKey = (e: KeyboardEvent<HTMLOListElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const i = events.findIndex((x) => x.id === selectedId);
    const n = events[Math.max(0, Math.min(events.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
    if (!n) return;
    setOpenedByKey(false);
    navigate(`/events/${n.id}`, { replace: true });
    listRef.current?.querySelector<HTMLButtonElement>(`[data-id="${n.id}"]`)?.focus();
  };

  const s = stats.data;
  return (
    <main className={`fr${eventId != null ? ' fr--detail-open' : ''}`} id="main">
      <h1 className="sr-only">Flight Recorder</h1>
      <div className="sr-only" aria-live="assertive">
        {announce.assertive}
      </div>
      <div className="sr-only" aria-live="polite">
        {announce.polite}
      </div>

      <section className="instruments" aria-label="Last 24 hours">
        {(['PASS', 'HOLD', 'STOP'] as const).map((v) => (
          <div key={v} className={`counter v-${v}`}>
            <span className="counter__label">
              <VerdictIcon verdict={v} size={11} /> {v}
            </span>
            <span className="counter__value mono">{s ? s.counts[v] : '–'}</span>
          </div>
        ))}
        <div className="counter counter--heal">
          <span className="counter__label">Self-corrections</span>
          <span className="counter__value mono">{s ? s.selfCorrections : '–'}</span>
        </div>
        <div className="counter counter--lat">
          <span className="counter__label">Latency p50 / p95</span>
          <span className="counter__value counter__value--sm mono">
            {s?.p50LatencyMs != null ? `${s.p50LatencyMs} / ${s.p95LatencyMs} ms` : '–'}
          </span>
        </div>
        <span className="instruments__window muted mono">24h</span>
        <span className={`live live--${live}`}>
          <span className="live__dot" aria-hidden="true" />
          {live === 'live' ? 'Live' : live === 'connecting' ? 'Connecting' : 'Reconnecting'}
        </span>
      </section>

      <div className="fr__cols">
        <section className="timeline" aria-label="Timeline">
          <div className="timeline__head">
            <h2 className="timeline__title">Timeline</h2>
            <div className="filters" role="group" aria-label="Filter by verdict">
              {(['ALL', 'STOP', 'HOLD', 'PASS'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  className={`fchip${f !== 'ALL' ? ` v-${f}` : ''}`}
                  aria-pressed={filter === f}
                  onClick={() => setFilter(f)}
                >
                  {f !== 'ALL' && <VerdictIcon verdict={f} size={10} />}
                  {f === 'ALL' ? 'All' : f}
                </button>
              ))}
            </div>
          </div>
          {error && <ErrorBanner error={error} onRetry={() => load(filter)} />}
          {loading && !events.length ? (
            <Skeleton rows={8} />
          ) : !events.length && !error ? (
            filter === 'ALL' ? (
              <div className="empty">
                <svg width="40" height="40" viewBox="0 0 16 16" aria-hidden="true" className="empty__mark">
                  <path
                    d="M5.3 1h5.4L15 5.3v5.4L10.7 15H5.3L1 10.7V5.3z"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth=".8"
                  />
                </svg>
                <p>
                  No agent activity yet. Run your agent in a repo where{' '}
                  <code className="code-inline">slopstop init</code> ran.
                </p>
                <CommandLine command="npx slopstop-cli init" />
              </div>
            ) : (
              <p className="empty muted">No {filter} events in the recorded history.</p>
            )
          ) : (
            <ol
              className="rows"
              ref={listRef}
              onKeyDown={onKey}
              aria-live="polite"
              aria-relevant="additions"
              aria-label="Agent actions, newest first"
            >
              {events.map((e) => (
                <li key={e.id} className={`row v-${e.verdict}${fresh.has(e.id) ? ' row--new' : ''}`}>
                  <button
                    type="button"
                    data-id={e.id}
                    className="row__btn"
                    aria-current={e.id === selectedId ? 'true' : undefined}
                    onClick={(ev) => open(e.id, ev.detail === 0)}
                    tabIndex={e.id === selectedId ? 0 : -1}
                  >
                    <time className="row__time mono" dateTime={e.ts}>
                      {fmtTime(e.ts)}
                    </time>
                    <span className="row__agent" title={AGENT[e.agent] ?? e.agent}>
                      <AgentGlyph agent={e.agent} />
                      <span className="row__agent-label">{AGENT[e.agent] ?? e.agent}</span>
                    </span>
                    <span className="row__summary mono">{e.action_summary}</span>
                    <span className="row__stamp">
                      <VerdictStamp verdict={e.verdict} size="sm" animate={fresh.has(e.id)} />
                    </span>
                    {e.followed_by && (
                      <span
                        className={`row__heal${e.followed_by.verdict === 'PASS' ? '' : ' row__heal--partial'}`}
                      >
                        {e.followed_by.verdict === 'PASS' ? 'self-corrected ✓' : 'followed up'}
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ol>
          )}
          {hasMore && (
            <button
              type="button"
              className="btn btn--ghost btn--block"
              onClick={loadMore}
              disabled={loadingMore}
            >
              {loadingMore ? 'Loading…' : 'Load older events'}
            </button>
          )}
        </section>

        <section className="detail-pane" aria-label="Event detail">
          <Link href="/" className="back">
            ← Timeline
          </Link>
          {selected ? (
            <Detail
              event={selected}
              llm={!!health?.llm}
              actions
              onChanged={() => load(filter)}
              focusOnMount={openedByKey}
            />
          ) : loading ? (
            <div className="detail-empty muted">Loading…</div>
          ) : eventId != null ? (
            <div className="detail-empty muted">Event #{eventId} not found.</div>
          ) : (
            <div className="detail-empty muted">Select an event to see the evidence.</div>
          )}
        </section>
      </div>
    </main>
  );
}
