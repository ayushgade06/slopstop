import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/space-grotesk/latin-500.css';
import '@fontsource/space-grotesk/latin-700.css';
import '@fontsource/jetbrains-mono/latin-400.css';
import '@fontsource/jetbrains-mono/latin-700.css';
import './tokens.css';
import './app.css';
import { type ReactNode, StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { getMode, type Health } from './api.ts';
import { Allowlist } from './pages/Allowlist.tsx';
import { Bench } from './pages/Bench.tsx';
import { Docs } from './pages/Docs.tsx';
import { FlightRecorder } from './pages/FlightRecorder.tsx';
import { Landing } from './pages/Landing.tsx';
import { Playground } from './pages/Playground.tsx';
import { Rules } from './pages/Rules.tsx';
import { Link, match, usePath } from './router.tsx';
import { Banner, useApi, Wordmark } from './ui.tsx';

const GITHUB = 'https://github.com/ayushgade06/slopstop';
const mode = getMode();

const NAV =
  mode === 'local'
    ? [
        ['/', 'Flight Recorder'],
        ['/rules', 'Rules'],
        ['/allowlist', 'Allowlist'],
        ['/playground', 'Playground'],
        ['/bench', 'Bench'],
      ]
    : [
        ['/', 'Product'],
        ['/playground', 'Playground'],
        ['/bench', 'Bench'],
        ['/docs', 'Docs'],
        [GITHUB, 'GitHub'],
      ];

function StatusPill({ h }: { h?: Health }) {
  if (!h) return <span className="pill pill--loading">Checking status…</span>;
  const ok = (b?: boolean) => (
    <>
      <span className={b ? 'ok' : 'bad'} aria-hidden="true">
        {b ? '✓' : '✗'}
      </span>
      <span className="sr-only">{b ? 'installed' : 'not installed'}</span>
    </>
  );
  return (
    <span className="pill" title={h.hookFile ?? undefined}>
      <span>
        Hook<span className="pill__long">: Claude Code</span> {ok(h.hookInstalled)}
      </span>
      <span className="pill__sep" aria-hidden="true">
        ·
      </span>
      <span>
        Shims<span className="pill__long">:</span> {h.shimActive ? 'on' : 'off'}
      </span>
      <span className="pill__sep" aria-hidden="true">
        ·
      </span>
      <span>
        <span className="pill__long">Policy: </span>
        <span className={h.policyMode === 'warn' ? 'warnmode' : ''}>{h.policyMode ?? '?'}</span>
      </span>
    </span>
  );
}

function App() {
  const path = usePath();
  const health = useApi<Health>('/api/health');
  const [dismissed, setDismissed] = useState(false);
  const h = health.data;
  const warnings = [
    ...(h?.configWarnings ?? []),
    ...(h?.lastError ? [typeof h.lastError === 'string' ? h.lastError : JSON.stringify(h.lastError)] : []),
  ];
  const active = (href: string) =>
    href === '/' ? path === '/' || path.startsWith('/events/') : path.startsWith(href);

  let page: ReactNode;
  const ev = match('/events/:id', path);
  if (path === '/' && mode === 'public') page = <Landing />;
  else if ((path === '/' || ev) && mode === 'local')
    page = <FlightRecorder health={h} eventId={ev ? Number(ev.id) : null} />;
  else if (path === '/rules' && mode === 'local') page = <Rules />;
  else if (path === '/allowlist' && mode === 'local') page = <Allowlist />;
  else if (path === '/playground') page = <Playground llm={!!h?.llm} />;
  else if (path === '/bench') page = <Bench />;
  else if (path === '/docs') page = <Docs />;
  else
    page = (
      <main className="page page--narrow" id="main">
        <h1>Not found</h1>
        <p className="muted">
          Nothing at <code className="code-inline">{path}</code>. <Link href="/">Go home</Link>.
        </p>
      </main>
    );

  return (
    <div className={`app app--${mode}`}>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="topbar">
        <Link href="/" className="topbar__brand" aria-label="slopstop home">
          <Wordmark size={21} />
          {mode === 'local' && <span className="topbar__tag mono">local</span>}
        </Link>
        <nav className="topbar__nav" aria-label="Main">
          {NAV.map(([href, label]) => (
            <Link key={href} href={href} className="navlink" aria-current={active(href) ? 'page' : undefined}>
              {label}
            </Link>
          ))}
        </nav>
        {mode === 'local' && (
          <div className="topbar__status">
            <StatusPill h={h} />
          </div>
        )}
      </header>
      {health.error && mode === 'local' && (
        <div className="banner-wrap">
          <Banner
            tone="stop"
            title={`Cannot reach the slopstop server (${health.error.code})`}
            action={
              <button type="button" className="btn btn--sm" onClick={health.reload}>
                Retry
              </button>
            }
          >
            {health.error.message} Is <code className="code-inline">slopstop serve</code> running?
          </Banner>
        </div>
      )}
      {mode === 'local' && warnings.length > 0 && !dismissed && (
        <div className="banner-wrap">
          <Banner tone="hold" title="Configuration needs attention" onDismiss={() => setDismissed(true)}>
            <ul className="plain">
              {warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          </Banner>
        </div>
      )}
      {page}
      {mode === 'public' && (
        <footer className="footer">
          <Wordmark size={16} />
          <span className="muted">The checkpoint between your AI agent and your machine.</span>
          <span className="footer__links">
            <a href={GITHUB} target="_blank" rel="noreferrer">
              GitHub
            </a>
            <Link href="/docs">Docs</Link>
            <span className="muted mono">MIT</span>
          </span>
        </footer>
      )}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
