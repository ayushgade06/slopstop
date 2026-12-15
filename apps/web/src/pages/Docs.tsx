import type { RuleInfo } from '../api.ts';
import { CommandLine, ErrorBanner, Skeleton, Ticks, useApi, VerdictIcon } from '../ui.tsx';

const CONFIG = `{
  "mode": "enforce",
  "failPolicy": "hold",
  "rules": {
    "SS-PKG-005": "off",
    "SS-CMD-001": "stop"
  },
  "thresholds": { "newbornDays": 14, "lowDownloads": 100 },
  "allow": {
    "packages": ["npm:internal-ui-kit"],
    "paths": [],
    "commands": []
  }
}`;

const TOC = [
  ['install', 'Install'],
  ['how', 'How it works'],
  ['verdicts', 'Verdicts'],
  ['rules', 'Rules'],
  ['config', 'Configuration'],
  ['privacy', 'Privacy'],
  ['limits', 'Limitations'],
];

export function Docs() {
  const rules = useApi<{ rules: RuleInfo[] }>('/api/rules');
  return (
    <main className="page docs" id="main">
      <nav className="docs__toc" aria-label="On this page">
        <p className="eyebrow mono">Docs</p>
        <ol>
          {TOC.map(([id, t]) => (
            <li key={id}>
              <a href={`#${id}`}>{t}</a>
            </li>
          ))}
        </ol>
      </nav>
      <article className="docs__body">
        <h1>Slopstop documentation</h1>
        <p className="lede">
          Slopstop is a pre-execution firewall for AI coding agents. A Claude Code PreToolUse hook (and
          optional PATH shims) send every command, file write and secret read to a local engine, which returns
          PASS, HOLD or STOP with a reason the agent can act on.
        </p>

        <section id="install">
          <h2>Install</h2>
          <p>
            Run this in the repository where your agent works. It installs the Claude Code hook and writes a{' '}
            <code className="code-inline">slopstop.config.json</code>.
          </p>
          <CommandLine command="npx slopstop-cli init" />
          <p>
            Open the Flight Recorder to watch decisions live at{' '}
            <code className="code-inline">http://127.0.0.1:7878</code>:
          </p>
          <CommandLine command="slopstop serve" />
          <p>
            Also catch installs that don’t go through Claude Code tools (other agents, scripts) with PATH
            shims for npm, npx, pnpm, yarn, bun, pip, uv and poetry:
          </p>
          <CommandLine command="slopstop shim install" />
          <p className="muted small">
            Check status any time with <code className="code-inline">slopstop doctor</code>. Requires Node
            22.13 or newer.
          </p>
        </section>

        <section id="how">
          <h2>How it works</h2>
          <ol className="steps">
            <li>
              <strong>Parse.</strong> The command is tokenized (pipes,{' '}
              <code className="code-inline">&amp;&amp;</code>, subshells,{' '}
              <code className="code-inline">npx</code>/<code className="code-inline">uvx</code>) into actions:
              installs, remote script execution, network calls, deletes, file writes.
            </li>
            <li>
              <strong>Intel.</strong> For each package: does it exist on npm or PyPI, when was it first
              published, weekly downloads, install scripts, and malware advisories from OSV. Results are
              cached locally.
            </li>
            <li>
              <strong>Rules.</strong> Deterministic rules turn those facts into findings. Your config can
              change a rule’s level or allowlist a package, path or command.
            </li>
            <li>
              <strong>Decide.</strong> The strictest finding wins. The agent receives a message explaining
              why, plus verified alternatives when a package was blocked.
            </li>
          </ol>
          <p>
            Rules decide. AI explains. Registries verify. The optional AI explanation (Claude Haiku, needs{' '}
            <code className="code-inline">ANTHROPIC_API_KEY</code>) never changes a verdict.
          </p>
        </section>

        <section id="verdicts">
          <h2>Verdicts</h2>
          <dl className="verdict-defs">
            <div className="v-PASS">
              <dt>
                <VerdictIcon verdict="PASS" /> PASS
              </dt>
              <dd>Runs normally.</dd>
            </div>
            <div className="v-HOLD">
              <dt>
                <VerdictIcon verdict="HOLD" /> HOLD
              </dt>
              <dd>Claude Code asks you to confirm before it runs.</dd>
            </div>
            <div className="v-STOP">
              <dt>
                <VerdictIcon verdict="STOP" /> STOP
              </dt>
              <dd>Denied. The agent is told why and how to proceed.</dd>
            </div>
          </dl>
          <p className="muted small">
            In <code className="code-inline">"mode": "warn"</code>, STOP is downgraded to HOLD. If a registry
            or OSV can’t be reached, <code className="code-inline">failPolicy</code> decides (default HOLD),
            never a silent pass.
          </p>
        </section>

        <section id="rules">
          <h2>Rules</h2>
          {rules.error && <ErrorBanner error={rules.error} onRetry={rules.reload} />}
          {rules.loading && <Skeleton rows={6} />}
          {rules.data && (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">ID</th>
                    <th scope="col">Rule</th>
                    <th scope="col">Default</th>
                  </tr>
                </thead>
                <tbody>
                  {rules.data.rules.map((r) => (
                    <tr key={r.id}>
                      <td className="mono nowrap">{r.id}</td>
                      <td>
                        <strong>{r.title}</strong>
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
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section id="config">
          <h2>Configuration</h2>
          <p>
            Settings resolve in order: <code className="code-inline">slopstop.config.json</code> in the repo,
            then <code className="code-inline">~/.slopstop/config.json</code>, then defaults. Rule levels are{' '}
            <code className="code-inline">default</code>, <code className="code-inline">pass</code>,{' '}
            <code className="code-inline">hold</code>, <code className="code-inline">stop</code> or{' '}
            <code className="code-inline">off</code>.
          </p>
          <pre className="code-block">
            <code>{CONFIG}</code>
          </pre>
        </section>

        <section id="privacy">
          <h2>Privacy</h2>
          <ul>
            <li>
              Local mode runs on your machine. Only package names are sent to npm, PyPI and OSV to look them
              up.
            </li>
            <li>
              Decisions are stored in a local SQLite database (
              <code className="code-inline">~/.slopstop/slopstop.db</code>) for 30 days, with secrets
              redacted.
            </li>
            <li>
              The public playground does not store what you type. It keeps only aggregate PASS/HOLD/STOP
              counters.
            </li>
            <li>
              AI explanations are off unless you set an API key; they send the redacted findings for that one
              decision.
            </li>
          </ul>
        </section>

        <section id="limits">
          <h2>Limitations</h2>
          <ul>
            <li>
              Rules are heuristics. A brand-new legitimate package can be held; a well-aged malicious package
              without an OSV advisory can pass.
            </li>
            <li>Package intelligence covers npm and PyPI only.</li>
            <li>
              Slopstop is a checkpoint, not a sandbox. It does not isolate or monitor code once it runs.
            </li>
            <li>
              Shell parsing covers common forms; heavily obfuscated commands may not be fully understood.
            </li>
          </ul>
        </section>
      </article>
    </main>
  );
}
