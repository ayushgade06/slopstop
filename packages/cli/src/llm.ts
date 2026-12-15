import { createHash } from 'node:crypto';
import type { Cache, Decision, Ecosystem } from '@slopstop/engine';
import { redactDeep } from '@slopstop/engine';

// The plan names Haiku for this optional, off-the-hot-path explainer.
export const LLM_MODEL = 'claude-haiku-5-5';
const SYSTEM =
  'You are explaining a security decision made by Slopstop, a checkpoint for AI coding agents. ' +
  'Use only facts present in the JSON. At most 3 sentences, plain English, for a developer who is new to supply-chain security. ' +
  'No speculation, no invented package names, numbers or advisories. Do not use markdown.';

export function llmAvailable(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
}

async function client() {
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  return new Anthropic({ timeout: 8000, maxRetries: 1 });
}

function textOf(content: { type: string; text?: string }[]): string {
  return content
    .filter((b) => b.type === 'text')
    .map((b) => b.text ?? '')
    .join('')
    .trim();
}

/** Plain-English explanation of a decision. Cached by decision hash. Never used by the hook. */
export async function explainDecision(
  decision: Pick<Decision, 'verdict' | 'findings' | 'agentMessage'>,
  summary: string,
  cache: Cache,
): Promise<string> {
  const payload = redactDeep({
    action: summary,
    verdict: decision.verdict,
    findings: decision.findings.map(({ ruleId, verdict, title, detail, evidence, suppressed }) => ({
      ruleId,
      verdict,
      title,
      detail,
      evidence,
      suppressed,
    })),
  });
  const key = `llm:${createHash('sha256').update(JSON.stringify(payload)).digest('hex')}`;
  const hit = cache.get(key);
  if (typeof hit === 'string') return hit;
  const c = await client();
  const res = await c.messages.create({
    model: LLM_MODEL,
    max_tokens: 400,
    output_config: { effort: 'low' },
    system: SYSTEM,
    messages: [
      { role: 'user', content: `Decision JSON:\n${JSON.stringify(payload, null, 2)}\n\nExplain it.` },
    ],
  } as any);
  if ((res as any).stop_reason === 'refusal') throw new Error('The model declined to explain this decision.');
  const text = textOf(res.content as any);
  if (!text) throw new Error('Empty explanation');
  cache.set(key, text, 30 * 86400);
  return text;
}

/**
 * Ask the model for candidate package names when the deterministic search found none.
 * Callers MUST verify every name (verifiedAlternatives) before showing it.
 */
export async function suggestPackageNames(
  eco: Ecosystem,
  wanted: string,
  context: string,
): Promise<string[]> {
  const c = await client();
  const res = await c.messages.create({
    model: LLM_MODEL,
    max_tokens: 200,
    output_config: { effort: 'low' },
    system:
      'Reply with up to 5 real, widely used package names, one per line, nothing else. If unsure, reply with nothing.',
    messages: [
      {
        role: 'user',
        content: `Ecosystem: ${eco === 'npm' ? 'npm' : 'PyPI'}. Someone tried to install "${wanted}", which does not exist. Context: ${context.slice(0, 300)}. Which real packages do what they most likely wanted?`,
      },
    ],
  } as any);
  return textOf(res.content as any)
    .split('\n')
    .map((l) =>
      l
        .trim()
        .replace(/^[-*\d.\s`]+|`$/g, '')
        .toLowerCase(),
    )
    .filter((l) => /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/.test(l))
    .slice(0, 5);
}
