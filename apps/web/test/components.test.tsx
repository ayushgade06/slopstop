// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { EventRow } from '../src/api.ts';
import { Detail } from '../src/Detail.tsx';
import { VerdictStamp, fmtNum } from '../src/ui.tsx';
import { render } from './setup.ts';

describe('VerdictStamp', () => {
  for (const [v, word] of [['PASS', 'Passed'], ['HOLD', 'Held for review'], ['STOP', 'Stopped']] as const) {
    it(`renders text, shape and aria for ${v}`, () => {
      const { container } = render(<VerdictStamp verdict={v} />);
      const el = container.querySelector('.stamp')!;
      expect(el.textContent).toBe(v);
      expect(el.getAttribute('role')).toBe('img');
      expect(el.getAttribute('aria-label')).toContain(v);
      expect(el.getAttribute('aria-label')).toContain(word);
      expect(el.classList.contains(`v-${v}`)).toBe(true);
      const svg = el.querySelector('svg')!;
      expect(svg.getAttribute('data-shape')).toBe(v);
      expect(svg.querySelector(v === 'PASS' ? 'circle' : 'path')).not.toBeNull();
    });
  }
});

const base: EventRow = {
  id: 7,
  ts: '2026-12-15T10:00:00.000Z',
  agent: 'claude-code',
  session_id: 's',
  cwd: '/p',
  tool: 'Bash',
  action_summary: 'npm install fuzzy-searchify',
  verdict: 'STOP',
  rule_ids: ['SS-PKG-001'],
  findings: [
    {
      ruleId: 'SS-PKG-001',
      verdict: 'STOP',
      title: 'Package does not exist',
      detail: 'npm returned 404',
      evidence: {
        registry: '404 Not Found',
        ecosystem: 'npm',
        package: 'fuzzy-searchify',
        weeklyDownloads: 1234567,
        verifiedAlternatives: [{ name: 'fuse.js', weeklyDownloads: 4500000 }],
      },
    },
    { ruleId: 'SS-PKG-002', verdict: 'STOP', title: 'Known malicious package', detail: '', evidence: { osv: ['MAL-2025-1'], ecosystem: 'npm', package: 'evil' }, suppressed: true },
  ],
  agent_message: 'SLOPSTOP STOP [SS-PKG-001]: Package does not exist.',
  human_message: 'Stopped: Package does not exist. Try fuse.js instead.',
  latency_ms: 42,
  followup_of: null,
  kind: 'shell',
  packages: ['npm:fuzzy-searchify'],
  followed_by: { id: 8, ts: '2026-12-15T10:00:04.200Z', action_summary: 'npm install fuse.js', verdict: 'PASS', seconds: 4.2 },
};

describe('Detail', () => {
  it('renders headline, evidence table, agent message and self-heal card', () => {
    const { container } = render(<Detail event={base} />);
    expect(container.querySelector('h2')!.textContent).toBe(base.human_message);
    expect(container.querySelector('.hazard')).not.toBeNull();
    const table = container.querySelector('table.evidence')!;
    const rows = [...table.querySelectorAll('tr')].map((r) => [r.querySelector('th')!.textContent, r.querySelector('td')!.textContent]);
    expect(rows).toContainEqual(['Registry response', '404 Not Found']);
    expect(rows).toContainEqual(['Weekly downloads', '1.2M / week']);
    const pkg = table.querySelector('a[href="https://www.npmjs.com/package/fuzzy-searchify"]');
    expect(pkg).not.toBeNull();
    expect(table.querySelector('a[href="https://www.npmjs.com/package/fuse.js"]')).not.toBeNull();
    // Suppressed finding dimmed, OSV id linked.
    const sup = container.querySelector('.finding--suppressed')!;
    expect(sup.textContent).toContain('allowlisted');
    expect(sup.querySelector('a[href="https://osv.dev/vulnerability/MAL-2025-1"]')).not.toBeNull();
    // Agent message verbatim.
    expect(container.querySelector('.code-block--agent')!.textContent).toBe(base.agent_message);
    // Self-heal card.
    const heal = container.querySelector('.selfheal')!;
    expect(heal.textContent).toContain('Agent self-corrected 4.2s later');
    expect(heal.textContent).toContain('npm install fuse.js');
    expect(heal.querySelector('.stamp')!.textContent).toBe('PASS');
  });

  it('hides the agent message for PASS and shows the SYS-001 banner', () => {
    const { container } = render(
      <Detail
        decision={{
          verdict: 'PASS',
          findings: [{ ruleId: 'SS-SYS-001', verdict: 'PASS', title: 'Could not verify', detail: 'timeout', evidence: { errors: [{ source: 'osv', message: 'timeout' }] } }],
          agentMessage: 'should not show',
          humanMessage: 'Passed: no issues found.',
          latencyMs: 3,
          engineVersion: '1.0.0',
          summary: 'npm i react',
        }}
      />,
    );
    expect(container.textContent).not.toContain('should not show');
    expect(container.textContent).toContain('Registry unreachable — failPolicy applied');
    expect(container.textContent).toContain('osv: timeout');
    expect(container.querySelector('.selfheal')).toBeNull();
  });
});

describe('fmtNum', () => {
  it('abbreviates', () => {
    expect(fmtNum(999)).toBe('999');
    expect(fmtNum(12_300)).toBe('12.3k');
    expect(fmtNum(1_200_000)).toBe('1.2M');
  });
});
