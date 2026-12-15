import { findSecrets } from '../secrets.ts';
import type { Action, Finding } from '../types.ts';

const SECRET_FILE_REF =
  /(@|<\s*|\bcat\s+|\btype\s+|get-content\s+|\$\(\s*cat\s+|--data-binary\s+@?|-T\s+|--upload-file\s+|-F\s+\S*=@)?[\w~./\\$:-]*(\.env(?!\.(example|sample|template))(\.[\w-]+)?\b|id_rsa|id_ed25519|id_ecdsa|\.aws[\\/]credentials|\.ssh\b|\.gnupg\b|\bcredentials(\.json)?\b|\.npmrc|\.pypirc|\.netrc|\.git-credentials|hosts\.yml|\.kube[\\/]config|\.docker[\\/]config\.json|\.pem\b)/i;
const SECRET_ENV =
  /\$(\{)?(env:)?[A-Z0-9_]*(TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|APIKEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIALS?)[A-Z0-9_]*\}?/i;
const ENV_DUMP =
  /(^|[;&|(]\s*)(env|printenv|set|export\s+-p|get-childitem\s+env:|gci\s+env:|dir\s+env:)\s*(\||>)/i;

/** SS-EGR-001: a network-capable command that carries secrets. Evaluated on the whole command line. */
export function egressRules(actions: Action[], command: string): Finding[] {
  const net = actions.find((a) => a.type === 'network');
  if (net?.type !== 'network') return [];
  const reasons: string[] = [];
  const evidence: Record<string, unknown> = { tool: net.bin };
  const secrets = findSecrets(command);
  if (secrets.length) {
    reasons.push(`an inline ${[...new Set(secrets.map((s) => s.type))].join(', ')}`);
    evidence.secretTypes = [...new Set(secrets.map((s) => s.type))];
  }
  const file = command.match(SECRET_FILE_REF);
  if (file) {
    reasons.push(`the secret file "${file[0].replace(/^[@<\s]+/, '').trim()}"`);
    evidence.secretFile = file[0].trim();
  }
  const env = command.match(SECRET_ENV);
  if (env) {
    reasons.push(`the environment variable ${env[0]}`);
    evidence.secretEnv = env[0];
  }
  if (ENV_DUMP.test(command)) {
    reasons.push('a dump of every environment variable');
    evidence.envDump = true;
  }
  if (!reasons.length) return [];
  const dest = net.argv.find(
    (a) => /^(https?|ftp):\/\//i.test(a) || /^[\w.-]+\.[a-z]{2,}(:\d+)?(\/|$)/i.test(a),
  );
  if (dest) evidence.destination = dest;
  return [
    {
      ruleId: 'SS-EGR-001',
      verdict: 'STOP',
      title: `Sends secrets over the network with ${net.bin}`,
      detail: `This ${net.bin} command includes ${reasons.join(' and ')}${dest ? ` and sends it to ${dest}` : ''}. This is how injected instructions steal credentials.`,
      evidence,
    },
  ];
}
