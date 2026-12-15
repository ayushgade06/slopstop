import { type FormEvent, useEffect, useState } from 'react';
import { ApiError, api, type ConfigResponse, type Policy } from '../api.ts';
import { ErrorBanner, Skeleton, useApi } from '../ui.tsx';

type Scope = 'package' | 'path' | 'command';
const KEY = { package: 'packages', path: 'paths', command: 'commands' } as const;
const HELP: Record<Scope, { title: string; hint: string; placeholder: string }> = {
  package: {
    title: 'Packages',
    hint: 'Installs of these pass every package rule. Format npm:name or pypi:name.',
    placeholder: 'npm:left-pad',
  },
  path: {
    title: 'Paths',
    hint: 'File reads and writes under these paths are not flagged.',
    placeholder: './fixtures/**',
  },
  command: {
    title: 'Commands',
    hint: 'Commands matching these are allowed as-is.',
    placeholder: 'curl -fsSL https://bun.sh/install | bash',
  },
};

export function Allowlist() {
  const cfg = useApi<ConfigResponse>('/api/config');
  const [policy, setPolicy] = useState<Policy | undefined>();
  const [prov, setProv] = useState<Record<string, unknown>>({});
  useEffect(() => {
    if (cfg.data) {
      setPolicy(cfg.data.policy);
      setProv(cfg.data.provenance);
    }
  }, [cfg.data]);

  return (
    <main className="page" id="main">
      <header className="page__head">
        <h1>Allowlist</h1>
        <p className="muted">
          Things you trust. Allowlisted findings still show up in the Flight Recorder, dimmed and marked
          “allowlisted”, but never block. Edits are written to{' '}
          {cfg.data?.editTarget ? (
            <code className="code-inline">{cfg.data.editTarget}</code>
          ) : (
            'your config file'
          )}
          .
        </p>
      </header>
      {cfg.error && <ErrorBanner error={cfg.error} onRetry={cfg.reload} />}
      {!policy && cfg.loading && <Skeleton rows={5} />}
      {policy && (
        <div className="allow-grid">
          {(['package', 'path', 'command'] as const).map((s) => (
            <AllowList
              key={s}
              scope={s}
              values={policy.allow[KEY[s]]}
              source={prov[`allow.${KEY[s]}`] as string | undefined}
              onPolicy={(p, pv) => {
                setPolicy(p);
                setProv(pv);
              }}
            />
          ))}
        </div>
      )}
    </main>
  );
}

function AllowList({
  scope,
  values,
  source,
  onPolicy,
}: {
  scope: Scope;
  values: string[];
  source?: string;
  onPolicy: (p: Policy, prov: Record<string, unknown>) => void;
}) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const h = HELP[scope];

  const call = async (method: 'POST' | 'DELETE', v: string) => {
    setBusy(v);
    setMsg(null);
    try {
      const r = await api<{ policy: Policy; provenance: Record<string, unknown> }>('/api/allow', {
        method,
        body: { scope, value: v },
      });
      onPolicy(r.policy, r.provenance);
      const still = r.policy.allow[KEY[scope]].includes(v);
      if (method === 'DELETE' && still)
        setMsg({ tone: 'err', text: `${v} is still allowed: it comes from another config file.` });
      else setMsg({ tone: 'ok', text: method === 'POST' ? `Added ${v}` : `Removed ${v}` });
      if (method === 'POST') setValue('');
    } catch (e) {
      setMsg({ tone: 'err', text: e instanceof ApiError ? `${e.code}: ${e.message}` : String(e) });
    } finally {
      setBusy(null);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const v = value.trim();
    if (!v) return;
    if (scope === 'package' && !/^(npm|pypi):\S+$/.test(v)) {
      setMsg({ tone: 'err', text: 'Package entries look like npm:name or pypi:name.' });
      return;
    }
    call('POST', v);
  };

  return (
    <section className="card allow" aria-labelledby={`al-${scope}`}>
      <header className="allow__head">
        <h2 id={`al-${scope}`}>{h.title}</h2>
        <span className="muted mono small">
          {values.length}
          {source ? ` · ${source}` : ''}
        </span>
      </header>
      <p className="muted small">{h.hint}</p>
      <form className="allow__form" onSubmit={submit}>
        <label className="sr-only" htmlFor={`in-${scope}`}>
          Add {scope}
        </label>
        <input
          id={`in-${scope}`}
          className="input mono"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={h.placeholder}
          maxLength={500}
          autoComplete="off"
          spellCheck={false}
        />
        <button type="submit" className="btn btn--primary" disabled={!value.trim() || busy !== null}>
          {busy === value.trim() && busy ? 'Adding…' : 'Add'}
        </button>
      </form>
      {msg && (
        <p className={`action-msg action-msg--${msg.tone} small`} role="status">
          {msg.text}
        </p>
      )}
      {values.length === 0 ? (
        <p className="muted small allow__empty">Nothing allowlisted.</p>
      ) : (
        <ul className="allow__list">
          {values.map((v) => (
            <li key={v}>
              <code className="mono">{v}</code>
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                disabled={busy === v}
                onClick={() => call('DELETE', v)}
                aria-label={`Remove ${v}`}
              >
                {busy === v ? 'Removing…' : 'Remove'}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
