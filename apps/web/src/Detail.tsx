import { type ReactNode, useEffect, useRef, useState } from 'react';
import { ApiError, api, type Decision, type EventRow, type Finding } from './api.ts';
import { Link } from './router.tsx';
import { Banner, CopyButton, fmtNum, fmtTime, VerdictIcon, VerdictStamp } from './ui.tsx';

type Props = ({ event: EventRow; decision?: undefined } | { decision: Decision; event?: undefined }) & {
  /** Show AI explain button (GET /api/health → llm). */
  llm?: boolean;
  /** Local mode: enables Allow / Explain / Copy JSON actions. */
  actions?: boolean;
  onChanged?: () => void;
  focusOnMount?: boolean;
};

const LABELS: Record<string, string> = {
  osv: 'OSV advisories',
  lookalikeOf: 'Looks like',
  distance: 'Edit distance',
  technique: 'Technique',
  weeklyDownloads: 'Weekly downloads',
  popularWeeklyDownloads: 'Look-alike weekly downloads',
  ageDays: 'Age',
  createdAt: 'First published',
  verifiedAlternatives: 'Verified alternatives',
  registry: 'Registry response',
  failPolicy: 'Fail policy',
  securityHolder: 'npm security placeholder',
  latestVersion: 'Latest version',
  hasInstallScripts: 'Install scripts',
  hallucinationList: 'On hallucination list',
  agentCli: 'Agent CLI',
  previousCommand: 'Previous command',
  secretTypes: 'Secret types',
  failedRules: 'Failed rules',
  releaseCount: 'Releases',
};
const MONO_KEYS = new Set([
  'command',
  'previousCommand',
  'spec',
  'pattern',
  'target',
  'resolved',
  'path',
  'file',
  'cwd',
  'flag',
  'host',
  'matched',
  'server',
  'agentCli',
  'tool',
  'latestVersion',
]);

const label = (k: string) =>
  LABELS[k] ?? k.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase());

export function pkgUrl(eco: unknown, name: string): string | null {
  if (eco === 'npm') return `https://www.npmjs.com/package/${name}`;
  if (eco === 'pypi') return `https://pypi.org/project/${name}/`;
  return null;
}

function PkgLink({ eco, name }: { eco: unknown; name: string }) {
  const url = pkgUrl(eco, name);
  return url ? (
    <a className="mono" href={url} target="_blank" rel="noreferrer">
      {name}
    </a>
  ) : (
    <span className="mono">{name}</span>
  );
}

export function EvidenceValue({
  k,
  v,
  ev,
}: {
  k: string;
  v: unknown;
  ev: Record<string, unknown>;
}): ReactNode {
  const eco = ev.ecosystem;
  if (v === null || v === undefined || v === '') return <span className="muted">—</span>;
  if (k === 'osv' && Array.isArray(v)) {
    if (!v.length) return <span className="muted">none</span>;
    return (
      <span className="chips">
        {v.map((id) => (
          <a
            key={String(id)}
            className="chip chip--stop mono"
            href={`https://osv.dev/vulnerability/${encodeURIComponent(String(id))}`}
            target="_blank"
            rel="noreferrer"
          >
            {String(id)}
          </a>
        ))}
      </span>
    );
  }
  if (k === 'verifiedAlternatives' && Array.isArray(v)) {
    if (!v.length) return <span className="muted">none verified</span>;
    return (
      <ul className="alts">
        {v.map((a: any) => (
          <li key={a.name}>
            <PkgLink eco={eco} name={a.name} />
            {typeof a.weeklyDownloads === 'number' && (
              <span className="muted mono"> {fmtNum(a.weeklyDownloads)}/wk</span>
            )}
            {typeof a.ageDays === 'number' && (
              <span className="muted mono"> · {fmtNum(a.ageDays)} days old</span>
            )}
          </li>
        ))}
      </ul>
    );
  }
  if ((k === 'package' || k === 'lookalikeOf') && typeof v === 'string')
    return <PkgLink eco={eco} name={v} />;
  if (k === 'ecosystem') return <span className="mono">{v === 'pypi' ? 'PyPI' : String(v)}</span>;
  if (k === 'errors' && Array.isArray(v)) {
    return (
      <ul className="plain">
        {v.map((e: any, i) => (
          <li key={i} className="mono">
            {e && typeof e === 'object'
              ? `${e.source ?? 'error'}: ${e.message ?? JSON.stringify(e)}`
              : String(e)}
          </li>
        ))}
      </ul>
    );
  }
  if (typeof v === 'number') {
    if (/downloads/i.test(k)) return <span className="mono">{fmtNum(v)} / week</span>;
    if (k === 'ageDays')
      return (
        <span className="mono">
          {fmtNum(v)} {v === 1 ? 'day' : 'days'}
        </span>
      );
    return <span className="mono">{v.toLocaleString('en-US')}</span>;
  }
  if (typeof v === 'boolean') return <span className="mono">{v ? 'yes' : 'no'}</span>;
  if (k === 'createdAt' && typeof v === 'string') {
    const d = new Date(v);
    return (
      <time className="mono" dateTime={v}>
        {Number.isNaN(d.getTime()) ? v : d.toISOString().slice(0, 10)}
      </time>
    );
  }
  if (typeof v === 'string')
    return MONO_KEYS.has(k) ? <code className="code-inline">{v}</code> : <span>{v}</span>;
  if (Array.isArray(v) && v.every((x) => typeof x !== 'object')) {
    return (
      <span className="chips">
        {v.map((x, i) => (
          <span key={i} className="chip mono">
            {String(x)}
          </span>
        ))}
      </span>
    );
  }
  return <pre className="json">{JSON.stringify(v, null, 2)}</pre>;
}

function FindingCard({ f }: { f: Finding }) {
  const entries = Object.entries(f.evidence ?? {}).filter(([k]) => k !== 'ecosystem' || !f.evidence.package);
  return (
    <article className={`finding v-${f.verdict}${f.suppressed ? ' finding--suppressed' : ''}`}>
      <header className="finding__head">
        <span className="chip mono finding__rule">
          <VerdictIcon verdict={f.verdict} size={11} />
          {f.ruleId}
        </span>
        <h4>{f.title}</h4>
        {f.suppressed && <span className="chip chip--muted">allowlisted</span>}
      </header>
      {f.detail && <p className="finding__detail">{f.detail}</p>}
      {entries.length > 0 && (
        <table className="evidence">
          <caption className="sr-only">Evidence for {f.ruleId}</caption>
          <tbody>
            {entries.map(([k, v]) => (
              <tr key={k}>
                <th scope="row">
                  {k === 'package' && f.evidence.ecosystem
                    ? `Package (${f.evidence.ecosystem === 'pypi' ? 'PyPI' : f.evidence.ecosystem})`
                    : label(k)}
                </th>
                <td>
                  <EvidenceValue k={k} v={v} ev={f.evidence} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </article>
  );
}

export function Detail(props: Props) {
  const { event, decision } = props;
  const verdict = event ? event.verdict : decision.verdict;
  const headline =
    (event ? event.human_message : decision.humanMessage) ||
    (verdict === 'PASS' ? 'Passed: no issues found.' : 'Flagged');
  const summary = event ? event.action_summary : (decision.summary ?? decision.input ?? '');
  const findings = (event ? event.findings : decision.findings) ?? [];
  const agentMessage = event ? event.agent_message : decision.agentMessage;
  const latency = event ? event.latency_ms : decision.latencyMs;
  const followed = event?.followed_by;
  const sys = findings.find((f) => f.ruleId === 'SS-SYS-001' && !f.suppressed);
  const active = findings.filter((f) => !f.suppressed);
  const suppressed = findings.filter((f) => f.suppressed);

  const h = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (props.focusOnMount) h.current?.focus();
  }, [props.focusOnMount, event?.id]);

  return (
    <section className={`detail v-${verdict}`} aria-label="Decision detail">
      {verdict === 'STOP' && <div className="hazard" aria-hidden="true" />}
      <header className="detail__head">
        <VerdictStamp key={event?.id ?? summary} verdict={verdict} size="lg" animate />
        <div className="detail__headline">
          <h2 ref={h} tabIndex={-1}>
            {headline}
          </h2>
          <p className="detail__meta mono">
            {event && (
              <>
                <span>#{event.id}</span>
                <span>{fmtTime(event.ts)}</span>
                <span>{event.agent}</span>
                {event.tool && <span>{event.tool}</span>}
              </>
            )}
            <span>{latency} ms</span>
            {decision?.engineVersion && <span>engine {decision.engineVersion}</span>}
          </p>
        </div>
      </header>

      {event?.followup_of && (
        <p className="detail__note">
          This is a follow-up to <Link href={`/events/${event.followup_of}`}>event #{event.followup_of}</Link>
          .
        </p>
      )}

      {sys && (
        <Banner tone="hold" title="Registry unreachable — failPolicy applied">
          {sys.detail}
        </Banner>
      )}

      {followed && <SelfHeal f={followed} />}

      <section className="block">
        <h3 className="block__title">What the agent tried</h3>
        <pre className="code-block">
          <code>{summary || '(empty)'}</code>
        </pre>
      </section>

      <section className="block">
        <h3 className="block__title">
          Evidence{' '}
          <span className="muted">
            {active.length ? `${active.length} finding${active.length === 1 ? '' : 's'}` : 'no findings'}
          </span>
        </h3>
        {active.length === 0 && suppressed.length === 0 && (
          <p className="muted">No rule matched. Nothing to show.</p>
        )}
        {active.map((f, i) => (
          <FindingCard key={`${f.ruleId}-${i}`} f={f} />
        ))}
        {suppressed.map((f, i) => (
          <FindingCard key={`s-${f.ruleId}-${i}`} f={f} />
        ))}
      </section>

      {verdict !== 'PASS' && agentMessage && (
        <section className="block">
          <div className="block__row">
            <h3 className="block__title">What we told the agent</h3>
            <CopyButton text={agentMessage} />
          </div>
          <pre className="code-block code-block--agent">
            <code>{agentMessage}</code>
          </pre>
        </section>
      )}

      {(props.actions || props.llm) && (
        <Actions {...props} findings={findings} summary={summary} verdict={verdict} />
      )}
    </section>
  );
}

function SelfHeal({ f }: { f: NonNullable<EventRow['followed_by']> }) {
  const healed = f.verdict === 'PASS';
  return (
    <Link href={`/events/${f.id}`} className={`selfheal${healed ? '' : ' selfheal--partial'}`}>
      <span className="selfheal__icon" aria-hidden="true">
        <svg width="28" height="28" viewBox="0 0 28 28">
          <path
            d="M5 14.5 11 20 23 8"
            fill="none"
            stroke="currentColor"
            strokeWidth="3"
            strokeLinecap="square"
          />
        </svg>
      </span>
      <span className="selfheal__body">
        <span className="selfheal__kicker">
          {healed ? 'Agent self-corrected' : 'Agent followed up'}{' '}
          <span className="selfheal__secs">{f.seconds}s</span> later
        </span>
        <span className="selfheal__cmd">
          <span aria-hidden="true">→ </span>
          <code>{f.action_summary}</code>
        </span>
      </span>
      <VerdictStamp verdict={f.verdict} />
    </Link>
  );
}

function Actions(props: Props & { findings: Finding[]; summary: string; verdict: EventRow['verdict'] }) {
  const { event, decision, findings } = props;
  const pkgs = [
    ...new Set(
      findings
        .filter(
          (f) =>
            !f.suppressed &&
            f.verdict !== 'PASS' &&
            typeof f.evidence?.package === 'string' &&
            (f.evidence.ecosystem === 'npm' || f.evidence.ecosystem === 'pypi'),
        )
        .map((f) => `${f.evidence.ecosystem}:${f.evidence.package}`),
    ),
  ];
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [explain, setExplain] = useState<string | null>(null);

  const allow = async (value: string) => {
    setBusy(value);
    setMsg(null);
    try {
      await api('/api/allow', { method: 'POST', body: { scope: 'package', value } });
      setMsg({ tone: 'ok', text: `${value} added to the allowlist. Future installs of it will pass.` });
      props.onChanged?.();
    } catch (e) {
      setMsg({ tone: 'err', text: e instanceof ApiError ? `${e.code}: ${e.message}` : String(e) });
    } finally {
      setBusy(null);
      setConfirm(null);
    }
  };
  const doExplain = async () => {
    setBusy('explain');
    setMsg(null);
    try {
      const r = event
        ? await api<{ text: string }>(`/api/explain/${event.id}`, { method: 'POST' })
        : await api<{ text: string }>('/api/explain', {
            method: 'POST',
            body: {
              verdict: props.verdict,
              findings: findings.slice(0, 20),
              summary: props.summary.slice(0, 4000),
            },
          });
      setExplain(r.text);
    } catch (e) {
      const ae = e as ApiError;
      setMsg({
        tone: 'err',
        text: `${ae.code ?? 'ERROR'}: ${ae.message}${ae.retryAfter ? ` (retry in ${ae.retryAfter}s)` : ''}`,
      });
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="block">
      <h3 className="block__title">Actions</h3>
      <div className="actions">
        {props.actions &&
          pkgs.map((p) =>
            confirm === p ? (
              <span key={p} className="confirm">
                <button
                  type="button"
                  className="btn btn--danger btn--sm"
                  disabled={busy === p}
                  onClick={() => allow(p)}
                >
                  {busy === p ? 'Allowing…' : `Confirm: always allow ${p}`}
                </button>
                <button type="button" className="btn btn--ghost btn--sm" onClick={() => setConfirm(null)}>
                  Cancel
                </button>
              </span>
            ) : (
              <button key={p} type="button" className="btn btn--sm" onClick={() => setConfirm(p)}>
                Allow this package <span className="mono">{p}</span>
              </button>
            ),
          )}
        {props.llm && (
          <button
            type="button"
            className="btn btn--sm"
            onClick={doExplain}
            disabled={busy === 'explain'}
            aria-busy={busy === 'explain'}
          >
            {busy === 'explain' ? 'Explaining…' : event ? 'Explain' : 'Explain like I’m new'}
          </button>
        )}
        {props.actions && <CopyButton text={JSON.stringify(event ?? decision, null, 2)} label="Copy JSON" />}
      </div>
      {msg && (
        <p className={`action-msg action-msg--${msg.tone}`} role="status">
          {msg.text}
        </p>
      )}
      {explain && (
        <div className="explain">
          <p className="explain__label">
            AI explanation (Claude Haiku) — verdicts are decided by rules, not AI
          </p>
          <p className="explain__text">{explain}</p>
        </div>
      )}
    </section>
  );
}
