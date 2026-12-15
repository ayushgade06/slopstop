import { useEffect, useState } from 'react';
import type { RuleInfo } from '../api.ts';
import { Link } from '../router.tsx';
import { CommandLine, useApi, VerdictIcon, VerdictStamp } from '../ui.tsx';
import { ProofTiles, useBench } from './Bench.tsx';

const GITHUB = 'https://github.com/ayushgade06/slopstop';

/** Real recording if one is published at /media/self-heal.gif; otherwise an explicitly labelled illustration. */
function SelfHealVisual() {
  const [gif, setGif] = useState(false);
  useEffect(() => {
    const img = new Image();
    img.onload = () => setGif(true);
    img.src = '/media/self-heal.gif';
  }, []);
  if (gif)
    return (
      <figure className="hero-visual">
        <img
          src="/media/self-heal.gif"
          alt="Recording: Claude Code tries to install a package that does not exist, slopstop stops it, and the agent installs a real package instead."
          className="hero-gif"
        />
      </figure>
    );
  return (
    <figure className="hero-visual illo" aria-label="Illustration of the self-correction flow">
      <div className="illo__bar">
        <span className="illo__dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <span className="mono">agent session</span>
        <span className="illo__tag mono">illustration</span>
      </div>
      <ol className="illo__body mono">
        <li className="illo__step s1">
          <span className="illo__who">agent</span> I’ll add fuzzy search.
        </li>
        <li className="illo__step s2">
          <span className="illo__cmd">
            <span className="illo__prompt">$</span> npm install fuzzy-searchify
          </span>
        </li>
        <li className="illo__step s3 illo__verdict">
          <VerdictStamp verdict="STOP" size="md" />
          <span>
            <span className="illo__rule">SS-PKG-001</span> Package does not exist on npm
          </span>
        </li>
        <li className="illo__step s4 illo__msg">
          <span className="illo__who illo__who--ss">slopstop → agent</span>
          Installing a name that does not exist is how slopsquatting starts. Install a verified alternative
          instead.
        </li>
        <li className="illo__step s5">
          <span className="illo__who">agent</span> That package doesn’t exist. Using fuse.js instead.
        </li>
        <li className="illo__step s6">
          <span className="illo__cmd">
            <span className="illo__prompt">$</span> npm install fuse.js
          </span>
        </li>
        <li className="illo__step s7 illo__verdict">
          <VerdictStamp verdict="PASS" size="md" />
          <span className="illo__heal">self-corrected ✓</span>
        </li>
      </ol>
      <figcaption className="illo__caption small">
        Illustration of the flow, not live data. Try it for real in the{' '}
        <Link href="/playground">playground</Link>.
      </figcaption>
    </figure>
  );
}

function HowItWorks() {
  return (
    <section className="how" aria-labelledby="how-title">
      <h2 id="how-title">How it works</h2>
      <p className="muted how__lede">
        Every command and file write your agent attempts goes through the checkpoint before it runs.
      </p>
      <div
        className="flow"
        role="img"
        aria-label="Agent sends an action to the slopstop hook. The engine parses it, looks up npm, PyPI and OSV, runs rules, and decides. The verdict and reason go back to the agent."
      >
        <div className="flow__node">
          <span className="flow__k mono">01</span>
          <strong>Agent</strong>
          <span className="muted small">Claude Code tool call, or npm / pip via PATH shims</span>
        </div>
        <div className="flow__arrow" aria-hidden="true" />
        <div className="flow__node">
          <span className="flow__k mono">02</span>
          <strong>slopstop hook</strong>
          <span className="muted small">PreToolUse, before anything executes</span>
        </div>
        <div className="flow__arrow" aria-hidden="true" />
        <div className="flow__node flow__engine">
          <span className="flow__k mono">03</span>
          <strong>Engine</strong>
          <ol className="flow__pipe mono small">
            <li>parse</li>
            <li>intel: npm · PyPI · OSV</li>
            <li>rules</li>
            <li>decide</li>
          </ol>
        </div>
        <div className="flow__arrow" aria-hidden="true" />
        <div className="flow__node flow__out">
          <span className="flow__k mono">04</span>
          <strong>Verdict + reason</strong>
          <span className="flow__verdicts">
            <span className="tag v-PASS">
              <VerdictIcon verdict="PASS" size={10} /> PASS
            </span>
            <span className="tag v-HOLD">
              <VerdictIcon verdict="HOLD" size={10} /> HOLD
            </span>
            <span className="tag v-STOP">
              <VerdictIcon verdict="STOP" size={10} /> STOP
            </span>
          </span>
          <span className="muted small">The agent reads the reason and corrects itself</span>
        </div>
      </div>
      <ul className="principles">
        <li>
          <strong>Rules decide.</strong>{' '}
          <span className="muted">Deterministic, auditable rules produce every verdict.</span>
        </li>
        <li>
          <strong>AI explains.</strong>{' '}
          <span className="muted">An optional model writes plain-language explanations, never verdicts.</span>
        </li>
        <li>
          <strong>Registries verify.</strong>{' '}
          <span className="muted">Package facts come live from npm, PyPI and OSV, never from a model.</span>
        </li>
      </ul>
    </section>
  );
}

function Catches() {
  const r = useApi<{ rules: RuleInfo[] }>('/api/rules');
  if (!r.data) return null;
  return (
    <section className="catches" aria-labelledby="catch-title">
      <h2 id="catch-title">What it checks</h2>
      <ul className="catch-list">
        {r.data.rules
          .filter((x) => x.family !== 'system')
          .map((x) => (
            <li key={x.id}>
              <span className="mono catch-id">{x.id}</span>
              <span>{x.title}</span>
              {x.defaultVerdict !== 'dynamic' ? (
                <span className={`tag v-${x.defaultVerdict}`}>
                  <VerdictIcon verdict={x.defaultVerdict} size={9} /> {x.defaultVerdict}
                </span>
              ) : (
                <span className="tag tag--muted">varies</span>
              )}
            </li>
          ))}
      </ul>
    </section>
  );
}

export function Landing() {
  const bench = useBench();
  return (
    <main className="landing" id="main">
      <section className="hero">
        <div className="hero__copy">
          <p className="eyebrow mono">Pre-execution firewall for AI coding agents</p>
          <h1>Your AI agent just tried to install a package that doesn’t exist.</h1>
          <p className="hero__sub">
            The checkpoint between your AI agent and your machine. Slopstop checks every command and file
            write before it runs, stops hallucinated, typosquatted and malicious packages, and tells the agent
            why so it fixes itself.
          </p>
          <CommandLine command="npx slopstop-cli init" />
          <div className="hero__ctas">
            <Link href="/playground" className="btn btn--primary btn--lg">
              Try the playground
            </Link>
            <a href={GITHUB} className="btn btn--lg" target="_blank" rel="noreferrer">
              View on GitHub
            </a>
          </div>
        </div>
        <SelfHealVisual />
      </section>

      <section className="proof" aria-labelledby="proof-title">
        <div className="proof__head">
          <h2 id="proof-title">Measured, not claimed</h2>
          <Link href="/bench" className="arrowlink">
            Methodology and datasets →
          </Link>
        </div>
        <ProofTiles bench={bench.data} loading={bench.loading} notFound={!!bench.error} />
      </section>

      <HowItWorks />
      <Catches />

      <section className="cta-band">
        <div>
          <h2>Put a checkpoint in front of your agent.</h2>
          <p className="muted">
            One command installs the Claude Code hook. Runs locally. Only package names leave your machine.
          </p>
        </div>
        <div className="cta-band__actions">
          <CommandLine command="npx slopstop-cli init" />
          <span className="cta-band__links">
            <Link href="/docs">Read the docs</Link>
            <Link href="/bench">See the benchmark</Link>
          </span>
        </div>
      </section>
    </main>
  );
}
