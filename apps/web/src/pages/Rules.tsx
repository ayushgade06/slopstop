import { useEffect, useState } from 'react';
import { ApiError, api, type ConfigResponse, type RuleLevel } from '../api.ts';
import { ErrorBanner, Skeleton, Ticks, useApi, VerdictIcon } from '../ui.tsx';

const LEVELS: RuleLevel[] = ['default', 'pass', 'hold', 'stop', 'off'];

export function Rules() {
  const cfg = useApi<ConfigResponse>('/api/config');
  const [data, setData] = useState<ConfigResponse | undefined>();
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ id: string; tone: 'ok' | 'err'; text: string } | null>(null);
  useEffect(() => setData(cfg.data), [cfg.data]);

  const setLevel = async (id: string, level: RuleLevel) => {
    setBusy(id);
    setMsg(null);
    try {
      const r = await api<Pick<ConfigResponse, 'policy' | 'provenance'>>(
        `/api/config/rules/${encodeURIComponent(id)}`,
        { method: 'PUT', body: { level } },
      );
      setData((d) => (d ? { ...d, ...r } : d));
      const now = r.policy.rules[id] ?? 'default';
      setMsg(
        level === 'default' && now !== 'default'
          ? {
              id,
              tone: 'err',
              text: `Still "${now}": another config file (${r.provenance[`rules.${id}`]}) also sets this rule.`,
            }
          : { id, tone: 'ok', text: `Saved ${id} = ${level}` },
      );
    } catch (e) {
      setMsg({ id, tone: 'err', text: e instanceof ApiError ? `${e.code}: ${e.message}` : String(e) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <main className="page" id="main">
      <header className="page__head">
        <h1>Rules</h1>
        <p className="muted">
          Every verdict comes from one of these deterministic rules. Change a level to override its default.
          Changes are written to{' '}
          {data?.editTarget ? <code className="code-inline">{data.editTarget}</code> : 'your config file'}.
        </p>
        {data && (
          <p className="muted mono small">
            mode={data.policy.mode} · failPolicy={data.policy.failPolicy}
          </p>
        )}
      </header>
      {cfg.error && <ErrorBanner error={cfg.error} onRetry={cfg.reload} />}
      {!data && cfg.loading && <Skeleton rows={8} />}
      {data && (
        <div className="table-wrap">
          <table className="table rules">
            <thead>
              <tr>
                <th scope="col">ID</th>
                <th scope="col">Rule</th>
                <th scope="col">Default</th>
                <th scope="col">Level</th>
              </tr>
            </thead>
            <tbody>
              {data.rules.map((r) => {
                const level = data.policy.rules[r.id] ?? 'default';
                const src = data.provenance[`rules.${r.id}`] as string | undefined;
                return (
                  <tr key={r.id} className={level !== 'default' ? 'is-modified' : ''}>
                    <td className="mono nowrap">{r.id}</td>
                    <td>
                      <strong>{r.title}</strong>
                      <span className="chip chip--muted family">{r.family}</span>
                      <p className="muted small">
                        <Ticks text={r.description} />
                      </p>
                    </td>
                    <td className="nowrap">
                      {r.defaultVerdict === 'dynamic' ? (
                        <span className="mono muted">dynamic</span>
                      ) : (
                        <span className={`tag v-${r.defaultVerdict}`}>
                          <VerdictIcon verdict={r.defaultVerdict} size={10} /> {r.defaultVerdict}
                        </span>
                      )}
                    </td>
                    <td>
                      <div className="level-cell">
                        <label className="sr-only" htmlFor={`lvl-${r.id}`}>
                          Level for {r.id}
                        </label>
                        <select
                          id={`lvl-${r.id}`}
                          className="select"
                          value={level}
                          disabled={busy === r.id}
                          onChange={(e) => setLevel(r.id, e.target.value as RuleLevel)}
                        >
                          {LEVELS.map((l) => (
                            <option key={l} value={l}>
                              {l}
                            </option>
                          ))}
                        </select>
                        {level !== 'default' && (
                          <span className="chip chip--hold" title={src ? `Set in ${src} config` : undefined}>
                            modified{src ? ` · ${src}` : ''}
                          </span>
                        )}
                        {msg?.id === r.id && (
                          <span className={`action-msg action-msg--${msg.tone} small`} role="status">
                            {msg.text}
                          </span>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
