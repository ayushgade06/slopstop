// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from '../src/api.ts';
import { match, navigate } from '../src/router.tsx';

describe('router', () => {
  it('matches params', () => {
    expect(match('/events/:id', '/events/42')).toEqual({ id: '42' });
    expect(match('/events/:id', '/events')).toBeNull();
    expect(match('/rules', '/rules')).toEqual({});
    expect(match('/rules', '/allowlist')).toBeNull();
  });
  it('navigate pushes and replaces history', () => {
    const before = history.length;
    navigate('/bench');
    expect(location.pathname).toBe('/bench');
    expect(history.length).toBe(before + 1);
    navigate('/docs', { replace: true });
    expect(location.pathname).toBe('/docs');
    expect(history.length).toBe(before + 1);
  });
});

describe('api', () => {
  afterEach(() => vi.unstubAllGlobals());
  const respond = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    vi.fn(async () => new Response(JSON.stringify(body), { status, headers }));

  it('sends the token on mutating requests only', async () => {
    const m = document.createElement('meta');
    m.name = 'slopstop-token';
    m.content = 'tok123';
    document.head.appendChild(m);
    const f = respond(200, { ok: true });
    vi.stubGlobal('fetch', f);
    await api('/api/allow', { method: 'POST', body: { scope: 'package', value: 'npm:x' } });
    await api('/api/health');
    const calls = f.mock.calls as unknown as [string, RequestInit][];
    expect((calls[0][1].headers as Record<string, string>)['X-Slopstop-Token']).toBe('tok123');
    expect(calls[0][1].body).toBe('{"scope":"package","value":"npm:x"}');
    expect((calls[1][1].headers as Record<string, string>)['X-Slopstop-Token']).toBeUndefined();
  });

  it('turns error bodies into ApiError with code, status and retryAfter', async () => {
    vi.stubGlobal('fetch', respond(429, { error: { code: 'RATE_LIMITED', message: 'Too many requests', retryAfter: 12 } }));
    const e = await api('/api/check', { method: 'POST', body: {} }).catch((x) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e.status).toBe(429);
    expect(e.code).toBe('RATE_LIMITED');
    expect(e.retryAfter).toBe(12);

    vi.stubGlobal('fetch', respond(413, { error: { code: 'TOO_LARGE', message: 'Body must be ≤ 8192 bytes' } }));
    const big = await api('/api/check', { method: 'POST', body: {} }).catch((x) => x);
    expect([big.status, big.code, big.retryAfter]).toEqual([413, 'TOO_LARGE', undefined]);
  });

  it('handles non-JSON errors and network failures', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Not found', { status: 404, statusText: 'Not Found' })));
    const e = await api('/x').catch((x) => x);
    expect([e.status, e.code]).toEqual([404, 'HTTP_404']);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fail'); }));
    const n = await api('/x').catch((x) => x);
    expect(n.code).toBe('NETWORK');
  });
});
