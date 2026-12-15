import type { Action, Context, Ecosystem, Manager, PkgRef } from '../types.ts';

/** PEP 503 normalization. */
export function normalizePypi(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/g, '-');
}

const NPM_NAME = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;
const PYPI_NAME = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

const NPM_INSTALL_SUBS = new Set([
  'install',
  'i',
  'add',
  'in',
  'ins',
  'inst',
  'insta',
  'instal',
  'isnt',
  'isnta',
  'isntal',
  'isntall',
]);

// Flags that consume the following token, per manager family.
const NPM_VALUE_FLAGS = new Set([
  '--registry',
  '--prefix',
  '--tag',
  '-w',
  '--workspace',
  '--omit',
  '--include',
  '--save-prefix',
  '--cache',
  '--userconfig',
  '--filter',
  '-F',
  '-C',
  '--dir',
  '--cwd',
  '--network-concurrency',
  '--mutex',
  '--modules-folder',
  '--cache-folder',
  '--global-folder',
  '--package',
  '-p',
  '--call',
  '-c',
  '--config',
  '--loglevel',
  '--os',
  '--cpu',
  '--libc',
  '--reporter',
  '--backend',
  '--cache-dir',
  '--save-text-lockfile',
  '--trust',
]);
const PIP_VALUE_FLAGS = new Set([
  '-r',
  '--requirement',
  '-c',
  '--constraint',
  '-i',
  '--index-url',
  '--extra-index-url',
  '--trusted-host',
  '-t',
  '--target',
  '--prefix',
  '-f',
  '--find-links',
  '--platform',
  '--python-version',
  '--implementation',
  '--abi',
  '--root',
  '--src',
  '--upgrade-strategy',
  '--progress-bar',
  '-e',
  '--editable',
  '--cache-dir',
  '--log',
  '--proxy',
  '--retries',
  '--timeout',
  '--exists-action',
  '--cert',
  '--client-cert',
  '--global-option',
  '--config-settings',
  '-C',
  '--only-binary',
  '--no-binary',
  '--report',
  '--python',
  '-p',
  '--index',
  '--default-index',
  '--group',
  '--optional',
  '--package',
  '--extra',
  '-G',
  '--source',
  '-E',
  '--extras',
  '--with',
  '-w',
  '--from',
  '--directory',
  '--project',
  '--spec',
  '--pip-args',
  '--suffix',
  '--branch',
  '--tag',
  '--rev',
  '-i',
  '--index-strategy',
  '--keyring-provider',
  '--resolution',
  '--prerelease',
  '--exclude-newer',
  '--link-mode',
  '--compile-bytecode',
  '--refresh-package',
  '--upgrade-package',
  '-P',
  '--reinstall-package',
  '--no-build-package',
  '--no-binary-package',
  '--no-sources-package',
]);
const REGISTRY_FLAGS = new Set([
  '--registry',
  '-i',
  '--index-url',
  '--extra-index-url',
  '--trusted-host',
  '--index',
  '--default-index',
  '-f',
  '--find-links',
]);

function hostOf(v: string): string {
  try {
    return new URL(v).host;
  } catch {
    return v;
  }
}

export function parseNpmSpec(raw: string): PkgRef {
  const s = raw.trim();
  const base = { ecosystem: 'npm' as const, raw: s };
  if (/^https?:\/\//i.test(s)) return { ...base, name: '', source: 'url' };
  if (
    /^(file:|link:|workspace:|\.{1,2}\/|\/|~\/|[A-Za-z]:[\\/])/.test(s) ||
    /\.(tgz|tar\.gz|tar)$/i.test(s)
  ) {
    return { ...base, name: '', source: 'path' };
  }
  if (
    /^(git\+|git:|github:|gitlab:|bitbucket:|gist:)/i.test(s) ||
    (/^[\w.-]+\/[\w.-]+(#.*)?$/.test(s) && !s.startsWith('@'))
  ) {
    return { ...base, name: '', source: 'git' };
  }
  // alias: name@npm:real@range
  const alias = s.match(/^(@?[^@]+)@npm:(@?[^@]+)(?:@(.*))?$/);
  if (alias) return { ...base, name: alias[2].toLowerCase(), spec: alias[3], source: 'registry' };
  const npmPrefixed = s.match(/^npm:(@?[^@]+)(?:@(.*))?$/);
  if (npmPrefixed)
    return { ...base, name: npmPrefixed[1].toLowerCase(), spec: npmPrefixed[2], source: 'registry' };
  const m = s.match(/^(@[^/@\s]+\/[^@\s]+|[^@\s]+)(?:@(.*))?$/);
  if (!m) return { ...base, name: '', source: 'path' };
  return { ...base, name: m[1].toLowerCase(), spec: m[2] || undefined, source: 'registry' };
}

export function parsePypiSpec(raw: string): PkgRef {
  const s = raw.trim();
  const base = { ecosystem: 'pypi' as const, raw: s };
  // PEP 508 direct reference: name @ url
  const direct = s.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?\s*@\s*(\S+)/);
  if (direct) {
    const url = direct[3];
    return {
      ...base,
      name: normalizePypi(direct[1]),
      source: /^git\+/i.test(url) ? 'git' : 'url',
      spec: url,
    };
  }
  if (/^git\+/i.test(s)) return { ...base, name: '', source: 'git' };
  if (/^(https?|ftp):\/\//i.test(s)) return { ...base, name: '', source: 'url' };
  if (
    /^(\.{1,2}[\\/]|[\\/]|~[\\/]|[A-Za-z]:[\\/]|file:)/.test(s) ||
    /\.(whl|tar\.gz|zip)$/i.test(s) ||
    s === '.'
  ) {
    return { ...base, name: '', source: 'path' };
  }
  const noMarker = s.split(';')[0].trim();
  const m = noMarker.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)\s*(\[[^\]]*\])?\s*(.*)$/);
  if (!m) return { ...base, name: '', source: 'path' };
  return { ...base, name: normalizePypi(m[1]), spec: (m[3] || '').trim() || undefined, source: 'registry' };
}

interface Split {
  positionals: string[];
  overrides: { flag: string; host: string }[];
  requirementFiles: string[];
  editable: boolean;
}

function splitArgs(args: string[], valueFlags: Set<string>): Split {
  const out: Split = { positionals: [], overrides: [], requirementFiles: [], editable: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') {
      out.positionals.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith('-')) {
      const eq = a.indexOf('=');
      const flag = eq > 0 ? a.slice(0, eq) : a;
      let value: string | undefined;
      if (eq > 0) value = a.slice(eq + 1);
      else if (valueFlags.has(flag)) {
        value = args[i + 1];
        i++;
      }
      if (value !== undefined) {
        if (REGISTRY_FLAGS.has(flag)) out.overrides.push({ flag, host: hostOf(value) });
        if (flag === '-r' || flag === '--requirement') out.requirementFiles.push(value);
        if (flag === '-e' || flag === '--editable') out.editable = true;
      }
      continue;
    }
    out.positionals.push(a);
  }
  return out;
}

function readRequirements(file: string, ctx: Partial<Context> | undefined, depth = 0): string[] {
  if (!ctx?.readFile || depth > 2) return [];
  const sep = ctx.platform === 'win32' ? '\\' : '/';
  const abs = /^([A-Za-z]:[\\/]|\/)/.test(file) ? file : `${ctx.cwd ?? '.'}${sep}${file}`;
  const text = ctx.readFile(abs);
  if (!text) return [];
  const specs: string[] = [];
  for (let line of text.split(/\r?\n/)) {
    line = line.replace(/(^|\s)#.*$/, '').trim();
    if (!line) continue;
    const nested = line.match(/^(-r|--requirement)\s*=?\s*(\S+)/);
    if (nested) {
      specs.push(...readRequirements(nested[2], ctx, depth + 1));
      continue;
    }
    if (line.startsWith('-')) continue; // -e, --index-url etc.
    specs.push(line);
  }
  return specs;
}

function build(
  ecosystem: Ecosystem,
  manager: Manager,
  specs: string[],
  executes: boolean,
  raw: string,
  overrides: Split['overrides'],
): Action[] {
  const out: Action[] = [];
  for (const o of overrides) out.push({ type: 'registry_override', host: o.host, flag: o.flag, raw });
  const packages = specs
    .filter(Boolean)
    .map((s) => (ecosystem === 'npm' ? parseNpmSpec(s) : parsePypiSpec(s)))
    // Drop unresolvable registry names (shell variables, templating) instead of reporting them as missing.
    .filter((p) => p.source !== 'registry' || (ecosystem === 'npm' ? NPM_NAME : PYPI_NAME).test(p.name));
  if (packages.length) out.push({ type: 'install', ecosystem, manager, packages, executes, raw });
  return out;
}

/**
 * Recognize package-manager invocations. Returns [] if `bin` is not an install/exec form.
 */
/** Bins commonly run through bare npx whose package has a different name on npm. */
const NPX_BIN_PACKAGES: Record<string, string> = {
  tsc: 'typescript',
  tsserver: 'typescript',
  ng: '@angular/cli',
  cdk: 'aws-cdk',
  sls: 'serverless',
  nest: '@nestjs/cli',
  vue: '@vue/cli',
};

export function parseInstall(bin: string, args: string[], raw: string, ctx?: Partial<Context>): Action[] {
  const lower = args.map((a) => a.toLowerCase());
  switch (bin) {
    case 'npm': {
      const sub = lower[0];
      if (sub && NPM_INSTALL_SUBS.has(sub)) {
        const s = splitArgs(args.slice(1), NPM_VALUE_FLAGS);
        return build('npm', 'npm', s.positionals, false, raw, s.overrides);
      }
      if (sub === 'exec' || sub === 'x') {
        const s = splitArgs(args.slice(1), NPM_VALUE_FLAGS);
        const pkgFlag = pkgFlagValues(args.slice(1));
        const specs = pkgFlag.length ? pkgFlag : s.positionals.slice(0, 1);
        return build('npm', 'npm', specs, true, raw, s.overrides);
      }
      if (sub === 'init' || sub === 'create') {
        // npm init foo -> create-foo ; npm init @scope -> @scope/create
        const s = splitArgs(args.slice(1), NPM_VALUE_FLAGS);
        const first = s.positionals[0];
        if (!first) return [];
        const pkg = first.startsWith('@')
          ? first.includes('/')
            ? first.replace(/\/([^/@]+)/, '/create-$1')
            : `${first}/create`
          : `create-${first}`;
        return build('npm', 'npm', [pkg], true, raw, s.overrides);
      }
      return [];
    }
    case 'npx': {
      const s = splitArgs(args, new Set([...NPM_VALUE_FLAGS, '-c', '--call']));
      const pkgFlag = pkgFlagValues(args);
      // Bare npx runs a local bin first; map well-known bins whose npm name is a different package.
      const specs = pkgFlag.length
        ? pkgFlag
        : s.positionals.slice(0, 1).map((n) => NPX_BIN_PACKAGES[n.toLowerCase()] ?? n);
      return build('npm', 'npx', specs, true, raw, s.overrides);
    }
    case 'pnpm':
    case 'yarn':
    case 'bun': {
      const manager = bin as Manager;
      let rest = args;
      // pnpm/yarn/bun filters before the subcommand, e.g. `pnpm --filter web add x`
      const s0 = splitArgs(rest, NPM_VALUE_FLAGS);
      const subIdx = rest.indexOf(s0.positionals[0] ?? '\0');
      if (subIdx < 0) return [];
      let sub = rest[subIdx].toLowerCase();
      rest = rest.slice(subIdx + 1);
      if (bin === 'yarn' && sub === 'global') {
        sub = (rest[0] ?? '').toLowerCase();
        rest = rest.slice(1);
      }
      if (sub === 'add' || ((bin === 'pnpm' || bin === 'bun') && (sub === 'install' || sub === 'i'))) {
        const s = splitArgs(rest, NPM_VALUE_FLAGS);
        return build('npm', manager, s.positionals, false, raw, [...s0.overrides, ...s.overrides]);
      }
      if (sub === 'dlx' || (bin === 'bun' && sub === 'x')) {
        const s = splitArgs(rest, NPM_VALUE_FLAGS);
        const pkgFlag = pkgFlagValues(rest);
        return build(
          'npm',
          manager,
          pkgFlag.length ? pkgFlag : s.positionals.slice(0, 1),
          true,
          raw,
          s.overrides,
        );
      }
      if (sub === 'create') {
        const s = splitArgs(rest, NPM_VALUE_FLAGS);
        const first = s.positionals[0];
        if (!first) return [];
        return build(
          'npm',
          manager,
          [first.startsWith('@') ? `${first}/create` : `create-${first.replace(/@.*$/, '')}`],
          true,
          raw,
          s.overrides,
        );
      }
      return [];
    }
    case 'bunx': {
      const s = splitArgs(args, NPM_VALUE_FLAGS);
      return build('npm', 'bunx', s.positionals.slice(0, 1), true, raw, s.overrides);
    }
    case 'pip':
    case 'pip3':
    case 'pip3.10':
    case 'pip3.11':
    case 'pip3.12':
    case 'pip3.13':
    case 'pip3.14':
      return parsePip(args, raw, ctx);
    case 'python':
    case 'python3':
    case 'py': {
      const mIdx = args.indexOf('-m');
      if (mIdx >= 0 && /^pip3?$/.test(args[mIdx + 1] ?? '')) return parsePip(args.slice(mIdx + 2), raw, ctx);
      if (mIdx >= 0 && args[mIdx + 1] === 'uv') return parseInstall('uv', args.slice(mIdx + 2), raw, ctx);
      return [];
    }
    case 'uv': {
      if (lower[0] === 'add') {
        const s = splitArgs(args.slice(1), PIP_VALUE_FLAGS);
        const reqs = s.requirementFiles.flatMap((f) => readRequirements(f, ctx));
        return build('pypi', 'uv', [...s.positionals, ...reqs], false, raw, s.overrides);
      }
      if (lower[0] === 'pip' && lower[1] === 'install') return parsePip(args.slice(2), raw, ctx, 'uv');
      if (lower[0] === 'tool' && (lower[1] === 'install' || lower[1] === 'run')) {
        const s = splitArgs(args.slice(2), PIP_VALUE_FLAGS);
        const from = flagValues(args.slice(2), ['--from', '--with', '-w']);
        return build(
          'pypi',
          'uv',
          [...from, ...s.positionals.slice(0, 1)],
          lower[1] === 'run',
          raw,
          s.overrides,
        );
      }
      return [];
    }
    case 'uvx': {
      const s = splitArgs(args, PIP_VALUE_FLAGS);
      const from = flagValues(args, ['--from', '--with', '-w']);
      const first = s.positionals[0];
      const specs = from.length ? from : first ? [first] : [];
      return build('pypi', 'uvx', specs, true, raw, s.overrides);
    }
    case 'poetry': {
      if (lower[0] !== 'add') return [];
      const s = splitArgs(args.slice(1), PIP_VALUE_FLAGS);
      return build('pypi', 'poetry', s.positionals, false, raw, s.overrides);
    }
    case 'pipx': {
      if (lower[0] !== 'install' && lower[0] !== 'run' && lower[0] !== 'inject') return [];
      const s = splitArgs(args.slice(1), PIP_VALUE_FLAGS);
      const specs = lower[0] === 'inject' ? s.positionals.slice(1) : s.positionals.slice(0, 1);
      return build('pypi', 'pipx', specs, lower[0] === 'run', raw, s.overrides);
    }
    default:
      return [];
  }
}

function pkgFlagValues(args: string[]): string[] {
  return flagValues(args, ['-p', '--package']);
}

function flagValues(args: string[], names: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    for (const n of names) {
      if (a === n && args[i + 1]) out.push(args[++i]);
      else if (a.startsWith(`${n}=`)) out.push(a.slice(n.length + 1));
    }
  }
  return out;
}

function parsePip(args: string[], raw: string, ctx?: Partial<Context>, manager: Manager = 'pip'): Action[] {
  const sub = args[0]?.toLowerCase();
  if (manager === 'pip' && sub !== 'install') return [];
  const rest = manager === 'pip' ? args.slice(1) : args;
  const s = splitArgs(rest, PIP_VALUE_FLAGS);
  const reqs = s.requirementFiles.flatMap((f) => readRequirements(f, ctx));
  return build('pypi', manager, [...s.positionals, ...reqs], false, raw, s.overrides);
}
