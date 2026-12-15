import { ErrorBanner, fmtNum, pct, Skeleton, Ticks, useApi } from '../ui.tsx';

export interface BenchJson {
  generatedAt?: string;
  engineVersion?: string;
  headline?: { label: string; value: string; detail?: string }[];
  datasets?: {
    id: string;
    ecosystem?: string;
    kind?: string;
    source?: string;
    snapshotDate?: string;
    size?: number;
    sha256?: string;
  }[];
  results?: Record<string, any>;
  perRule?: { ruleId: string; hits: number }[];
  method?: string[];
}

export const useBench = () => useApi<BenchJson>('/api/bench/latest');

const isRate = (k: string) => /rate|recall|accuracy|precision/i.test(k);
const fmtCell = (k: string, v: unknown): string => {
  if (typeof v === 'number')
    return isRate(k) || (k === 'split' && v <= 1) ? pct(v) : /^p\d+$|ms$/i.test(k) ? `${v} ms` : fmtNum(v);
  if (v == null) return '—';
  if (Array.isArray(v)) return String(v.length);
  if (typeof v === 'object')
    return Object.entries(v as object)
      .map(([a, b]) => `${a} ${fmtCell(k, b)}`)
      .join(' · ');
  return String(v);
};
const head = (k: string) => k.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase());

export function ProofTiles({
  bench,
  loading,
  notFound,
}: {
  bench?: BenchJson;
  loading: boolean;
  notFound: boolean;
}) {
  if (loading)
    return (
      <div className="tiles tiles--loading" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <div key={i} className="tile sk" />
        ))}
      </div>
    );
  const tiles = bench?.headline?.slice(0, 3) ?? [];
  if (bench && !tiles.length)
    return (
      <div className="tiles-empty">
        <strong>No headline figures in this benchmark run.</strong>
        <span className="muted">
          {' '}
          The latest run ({bench.generatedAt?.slice(0, 10) ?? 'undated'}) published detailed results only;
          every table is on the benchmark page.
        </span>
      </div>
    );
  if (notFound || !tiles.length)
    return (
      <div className="tiles-empty">
        <strong>Benchmark results not published yet.</strong>
        <span className="muted">
          {' '}
          Numbers appear here only after the benchmark runs against the published datasets. We don’t show
          placeholder figures.
        </span>
      </div>
    );
  return (
    <dl className="tiles">
      {tiles.map((t) => (
        <div key={t.label} className="tile">
          <dt className="tile__label">{t.label}</dt>
          <dd className="tile__value mono">{t.value}</dd>
          {t.detail && <dd className="tile__detail muted small">{t.detail}</dd>}
        </div>
      ))}
    </dl>
  );
}

function MetricsTable({ title, data }: { title: string; data: Record<string, any> }) {
  // Either { eco: {metrics} } or a flat {metrics}.
  const nested = Object.values(data).every((v) => v && typeof v === 'object' && !Array.isArray(v));
  const rows: [string, Record<string, unknown>][] = nested ? Object.entries(data) : [['all', data]];
  const cols = [
    ...new Set(
      rows.flatMap(([, r]) =>
        Object.keys(r).filter((k) => k !== 'confusion' && k !== 'caughtBy' && k !== 'note'),
      ),
    ),
  ];
  return (
    <section className="bench-block">
      <h3>{head(title)}</h3>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th scope="col">{nested ? 'Set' : ''}</th>
              {cols.map((c) => (
                <th key={c} scope="col" className="num">
                  {head(c)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(([name, r]) => (
              <tr key={name}>
                <th scope="row" className="mono">
                  {name}
                </th>
                {cols.map((c) => (
                  <td key={c} className="num mono">
                    {fmtCell(c, r[c])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.map(([name, r]) => (
        <div key={name}>
          {r.note != null && (
            <p className="muted small">
              {nested ? <span className="mono">{name}: </span> : null}
              {String(r.note)}
            </p>
          )}
          {r.caughtBy != null && (
            <p className="muted small mono">
              {nested ? `${name} ` : ''}caught by: {fmtCell('caughtBy', r.caughtBy)}
            </p>
          )}
          {r.confusion != null && <Confusion m={r.confusion as Record<string, Record<string, number>>} />}
        </div>
      ))}
    </section>
  );
}

function Confusion({ m }: { m: Record<string, Record<string, number>> }) {
  const labels = ['PASS', 'HOLD', 'STOP'].filter((l) => l in m || Object.values(m).some((r) => l in r));
  return (
    <div className="table-wrap">
      <table className="table confusion">
        <caption className="small muted">Confusion matrix (rows: expected, columns: actual)</caption>
        <thead>
          <tr>
            <th scope="col">expected ↓ / actual →</th>
            {labels.map((l) => (
              <th key={l} scope="col" className={`num v-${l}`}>
                {l}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {labels.map((r) => (
            <tr key={r}>
              <th scope="row" className={`v-${r}`}>
                {r}
              </th>
              {labels.map((c) => (
                <td key={c} className={`num mono${r === c ? ' diag' : ''}`}>
                  {m[r]?.[c] ?? 0}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function RuleBars({ data }: { data: { ruleId: string; hits: number }[] }) {
  const rows = [...data].sort((a, b) => b.hits - a.hits);
  const max = Math.max(1, ...rows.map((r) => r.hits));
  const rowH = 26;
  const labelW = 104;
  const W = 640;
  return (
    <svg
      className="bars"
      viewBox={`0 0 ${W} ${rows.length * rowH + 4}`}
      role="img"
      aria-label="Hits per rule"
    >
      <title>Hits per rule</title>
      {rows.map((r, i) => {
        const w = ((W - labelW - 70) * r.hits) / max;
        const fam = r.ruleId.split('-')[1];
        return (
          <g key={r.ruleId} transform={`translate(0 ${i * rowH + 2})`}>
            <text x="0" y="16" className="bars__label">
              {r.ruleId}
            </text>
            <rect x={labelW} y="4" width={W - labelW - 70} height="16" className="bars__track" />
            <rect
              x={labelW}
              y="4"
              width={Math.max(r.hits ? 2 : 0, w)}
              height="16"
              className={`bars__bar bars__bar--${fam}`}
            />
            <text x={labelW + w + 8} y="16" className="bars__value">
              {r.hits.toLocaleString('en-US')}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export function Bench() {
  const b = useBench();
  const d = b.data;
  const notFound = b.error?.status === 404;
  return (
    <main className="page" id="main">
      <header className="page__head">
        <p className="eyebrow mono">Benchmark</p>
        <h1>How often does the checkpoint get it right?</h1>
        <p className="muted">
          Measured against public datasets of hallucinated, malicious and popular packages plus a labelled
          command set. Every number on this page is read from the latest benchmark file.
        </p>
        {d && (
          <p className="muted mono small">
            {d.generatedAt && <>generated {d.generatedAt.slice(0, 10)}</>}
            {d.engineVersion && <> · engine {d.engineVersion}</>}
          </p>
        )}
      </header>
      {b.loading && !d && <Skeleton rows={6} />}
      {b.error && !notFound && <ErrorBanner error={b.error} onRetry={b.reload} />}
      {(notFound || d) && <ProofTiles bench={d} loading={false} notFound={notFound} />}
      {d && (
        <>
          {d.method?.length ? (
            <section className="bench-block">
              <h2>Method</h2>
              <ul className="method">
                {d.method.map((m, i) => (
                  <li key={i}>
                    <Ticks text={m} />
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {d.datasets?.length ? (
            <section className="bench-block">
              <h2>Datasets</h2>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">Dataset</th>
                      <th scope="col">Ecosystem</th>
                      <th scope="col">Kind</th>
                      <th scope="col">Source</th>
                      <th scope="col">Snapshot</th>
                      <th scope="col" className="num">
                        Size
                      </th>
                      <th scope="col">SHA-256</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.datasets.map((ds) => (
                      <tr key={ds.id}>
                        <th scope="row" className="mono">
                          {ds.id}
                        </th>
                        <td>{ds.ecosystem ?? '—'}</td>
                        <td>{ds.kind ?? '—'}</td>
                        <td className="small">{ds.source ?? '—'}</td>
                        <td className="mono nowrap">{ds.snapshotDate ?? '—'}</td>
                        <td className="num mono">{ds.size != null ? fmtNum(ds.size) : '—'}</td>
                        <td className="mono small" title={ds.sha256}>
                          {ds.sha256 ? `${ds.sha256.slice(0, 12)}…` : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}
          {d.results && (
            <section className="bench-block">
              <h2>Results</h2>
              {Object.entries(d.results).map(([k, v]) =>
                v && typeof v === 'object' ? <MetricsTable key={k} title={k} data={v} /> : null,
              )}
            </section>
          )}
          {d.perRule?.length ? (
            <section className="bench-block">
              <h2>Hits per rule</h2>
              <RuleBars data={d.perRule} />
            </section>
          ) : null}
        </>
      )}
    </main>
  );
}
