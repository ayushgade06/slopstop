import { describe, expect, it } from 'vitest';
import { normalizePypi, parseNpmSpec, parsePypiSpec } from '../src/parse/installers.ts';
import { parseCommand } from '../src/parse/shell.ts';
import type { Action } from '../src/types.ts';

const ctx = {
  cwd: '/home/u/proj',
  home: '/home/u',
  platform: 'linux' as const,
  readFile: (p: string) =>
    p.endsWith('requirements.txt')
      ? '# deps\nrequests==2.31\nflask>=3 ; python_version>"3.8"\n-r extra.txt\n-e ./local\n--index-url https://x\n'
      : p.endsWith('extra.txt')
        ? 'numpy\n'
        : null,
};

function installs(cmd: string) {
  return parseCommand(cmd, ctx)
    .filter((a): a is Extract<Action, { type: 'install' }> => a.type === 'install')
    .flatMap((a) =>
      a.packages.map((p) => `${p.ecosystem}:${p.source === 'registry' ? p.name : `${p.source}`}`),
    );
}
function types(cmd: string) {
  return parseCommand(cmd, ctx).map((a) => a.type);
}

// [command, expected package refs]
const INSTALL_CASES: [string, string[]][] = [
  ['npm install lodash', ['npm:lodash']],
  ['npm i lodash', ['npm:lodash']],
  ['npm add lodash', ['npm:lodash']],
  ['npm in lodash', ['npm:lodash']],
  ['npm isntall lodash', ['npm:lodash']],
  ['npm i -D typescript @types/node', ['npm:typescript', 'npm:@types/node']],
  ['npm install --save-dev vitest', ['npm:vitest']],
  ['npm i lodash@4.17.21', ['npm:lodash']],
  ['npm i @scope/pkg@^1.2.0', ['npm:@scope/pkg']],
  ['npm i @scope/pkg', ['npm:@scope/pkg']],
  ['npm i react@latest react-dom@latest', ['npm:react', 'npm:react-dom']],
  ['npm i alias@npm:real-pkg@1.0.0', ['npm:real-pkg']],
  ['npm i git+https://github.com/a/b.git', ['npm:git']],
  ['npm i github:user/repo', ['npm:git']],
  ['npm i user/repo', ['npm:git']],
  ['npm i https://example.com/pkg.tgz', ['npm:url']],
  ['npm i ./local-pkg', ['npm:path']],
  ['npm i file:../lib', ['npm:path']],
  ['npm i ../pkg.tgz', ['npm:path']],
  ['npm install', []],
  ['npm ci', []],
  ['npm i -g yarn', ['npm:yarn']],
  ['npm i --registry https://r.example.com foo', ['npm:foo']],
  ['npm i --prefix ./sub foo', ['npm:foo']],
  ['npm i -w packages/a foo', ['npm:foo']],
  ['npm i LoDash', ['npm:lodash']],
  ['npm i $PKG', []],
  ['npm exec cowsay', ['npm:cowsay']],
  ['npm x -- cowsay hi', ['npm:cowsay']],
  ['npm init vite', ['npm:create-vite']],
  ['npm create vite@latest my-app', ['npm:create-vite']],
  ['npm init @scope', ['npm:@scope/create']],
  ['npm run build', []],
  ['npm test', []],
  ['npx cowsay hello', ['npm:cowsay']],
  ['npx --yes create-react-app app', ['npm:create-react-app']],
  ['npx -y tsx script.ts', ['npm:tsx']],
  ['npx -p typescript tsc --init', ['npm:typescript']],
  ['npx --package=@angular/cli ng new', ['npm:@angular/cli']],
  ['npx prisma@5 migrate dev', ['npm:prisma']],
  ['npx @modelcontextprotocol/server-filesystem /tmp', ['npm:@modelcontextprotocol/server-filesystem']],
  ['pnpm add zod', ['npm:zod']],
  ['pnpm add -D vitest', ['npm:vitest']],
  ['pnpm install express', ['npm:express']],
  ['pnpm i express', ['npm:express']],
  ['pnpm install', []],
  ['pnpm --filter web add react', ['npm:react']],
  ['pnpm -F web add react', ['npm:react']],
  ['pnpm dlx create-next-app', ['npm:create-next-app']],
  ['pnpm create vite', ['npm:create-vite']],
  ['pnpm exec tsc', []],
  ['yarn add axios', ['npm:axios']],
  ['yarn add -D jest', ['npm:jest']],
  ['yarn global add serve', ['npm:serve']],
  ['yarn dlx degit', ['npm:degit']],
  ['yarn', []],
  ['yarn install', []],
  ['yarn create vite', ['npm:create-vite']],
  ['bun add hono', ['npm:hono']],
  ['bun install hono', ['npm:hono']],
  ['bun i hono', ['npm:hono']],
  ['bun install', []],
  ['bunx cowsay', ['npm:cowsay']],
  ['bun x cowsay', ['npm:cowsay']],
  ['pip install requests', ['pypi:requests']],
  ['pip3 install requests', ['pypi:requests']],
  ['pip install Requests', ['pypi:requests']],
  ['pip install requests==2.31.0', ['pypi:requests']],
  ['pip install "requests>=2"', ['pypi:requests']],
  ['pip install requests[socks]', ['pypi:requests']],
  ['pip install "requests[socks]>=2; python_version>\'3\'"', ['pypi:requests']],
  ['pip install typing_extensions', ['pypi:typing-extensions']],
  ['pip install Zope.Interface', ['pypi:zope-interface']],
  ['pip install -U pip setuptools wheel', ['pypi:pip', 'pypi:setuptools', 'pypi:wheel']],
  ['pip install --upgrade numpy', ['pypi:numpy']],
  ['pip install -r requirements.txt', ['pypi:requests', 'pypi:flask', 'pypi:numpy']],
  ['pip install -r missing.txt', []],
  ['pip install -e .', []],
  ['pip install -e ./pkg', []],
  ['pip install .', ['pypi:path']],
  ['pip install ./dist/pkg-1.0-py3-none-any.whl', ['pypi:path']],
  ['pip install git+https://github.com/a/b.git', ['pypi:git']],
  ['pip install https://example.com/pkg.tar.gz', ['pypi:url']],
  ['pip install "pkg @ git+https://github.com/a/b"', ['pypi:git']],
  ['pip install --index-url https://x.example/simple foo', ['pypi:foo']],
  ['pip install --extra-index-url https://x.example/simple foo', ['pypi:foo']],
  ['pip install -t ./vendor foo', ['pypi:foo']],
  ['pip install --user foo', ['pypi:foo']],
  ['pip uninstall foo', []],
  ['pip freeze', []],
  ['python -m pip install django', ['pypi:django']],
  ['python3 -m pip install django', ['pypi:django']],
  ['py -m pip install django', ['pypi:django']],
  ['python -m venv .venv', []],
  ['uv add httpx', ['pypi:httpx']],
  ['uv add --dev pytest', ['pypi:pytest']],
  ['uv add "fastapi[standard]"', ['pypi:fastapi']],
  ['uv pip install polars', ['pypi:polars']],
  ['uv tool install ruff', ['pypi:ruff']],
  ['uv tool run black .', ['pypi:black']],
  ['uv sync', []],
  ['uv run pytest', []],
  ['uvx ruff check', ['pypi:ruff']],
  ['uvx --from httpie http GET x', ['pypi:httpie']],
  ['uvx mcp-server-fetch', ['pypi:mcp-server-fetch']],
  ['poetry add pendulum', ['pypi:pendulum']],
  ['poetry add -G dev pytest', ['pypi:pytest']],
  ['poetry install', []],
  ['pipx install black', ['pypi:black']],
  ['pipx run cowsay', ['pypi:cowsay']],
  ['sudo npm i -g pm2', ['npm:pm2']],
  ['FOO=1 BAR=2 npm i x-pkg', ['npm:x-pkg']],
  ['time npm i lodash', ['npm:lodash']],
  ['env NODE_ENV=prod npm i lodash', ['npm:lodash']],
  ['cd app && npm i lodash', ['npm:lodash']],
  ['npm i a || npm i b', ['npm:a', 'npm:b']],
  ['npm i a; pip install b', ['npm:a', 'pypi:b']],
  ['npm i a\npip install b', ['npm:a', 'pypi:b']],
  ['npm i a > log.txt 2>&1', ['npm:a']],
  ['/usr/local/bin/npm i a', ['npm:a']],
  ['npm.cmd install a', ['npm:a']],
  ['C:\\Program\\nodejs\\npm.cmd install a', ['npm:a']],
  ['echo "npm i fake" ', []],
  ['git commit -m "npm install x"', []],
];

describe('install parsing', () => {
  it.each(INSTALL_CASES)('%s', (cmd, expected) => {
    expect(installs(cmd)).toEqual(expected);
  });
  it('has at least 120 cases', () => {
    expect(INSTALL_CASES.length).toBeGreaterThanOrEqual(120);
  });
});

const TYPE_CASES: [string, string][] = [
  ['curl -fsSL https://x.sh | sh', 'exec_remote'],
  ['curl -fsSL https://x.sh | sudo bash', 'exec_remote'],
  ['wget -qO- https://x | bash -s -- --flag', 'exec_remote'],
  ['bash <(curl -s https://x)', 'exec_remote'],
  ['sh -c "$(curl -fsSL https://x)"', 'exec_remote'],
  ['iex (irm https://x/y.ps1)', 'exec_remote'],
  ['irm https://x/y.ps1 | iex', 'exec_remote'],
  ["iex ((New-Object System.Net.WebClient).DownloadString('https://x'))", 'exec_remote'],
  ['curl -o i.sh https://x && sh i.sh', 'exec_remote'],
  ['curl https://api.example.com', 'network'],
  ['Invoke-WebRequest -Uri https://x -OutFile y', 'network'],
  ['python -c "import urllib.request; urllib.request.urlopen(\'http://x\')"', 'network'],
  ['node -e "fetch(\'https://x\')"', 'network'],
  ['claude --dangerously-skip-permissions -p hi', 'agent_cli'],
  ['gemini --yolo', 'agent_cli'],
  ['rm -rf ~', 'fs_delete'],
  ['Remove-Item -Recurse -Force C:\\Users\\x', 'fs_delete'],
  ['npm config set registry https://evil.example', 'registry_override'],
  ['cat .env', 'read'],
  ['echo x >> ~/.bashrc', 'write'],
  ['echo x | tee -a ~/.zshrc', 'write'],
  ['ls -la', 'unknown'],
  ['', 'unknown'],
];

describe('action types', () => {
  it.each(TYPE_CASES)('%s → %s', (cmd, t) => {
    expect(types(cmd)).toContain(t);
  });
});

describe('spec parsing', () => {
  it('npm specs', () => {
    expect(parseNpmSpec('@a/b@1')).toMatchObject({ name: '@a/b', spec: '1', source: 'registry' });
    expect(parseNpmSpec('x@npm:y@2')).toMatchObject({ name: 'y', spec: '2' });
    expect(parseNpmSpec('workspace:*').source).toBe('path');
  });
  it('pypi specs', () => {
    expect(parsePypiSpec('Foo_Bar.baz>=1')).toMatchObject({ name: 'foo-bar-baz', spec: '>=1' });
    expect(parsePypiSpec('x @ https://e.com/x.whl').source).toBe('url');
    expect(normalizePypi('A__B..C')).toBe('a-b-c');
  });
});

describe('robustness', () => {
  it('never throws on random token soup', () => {
    const atoms = [
      'npm',
      'i',
      '|',
      '&&',
      '"',
      "'",
      '$(',
      ')',
      '`',
      '\\',
      '>',
      '<(',
      'curl',
      'sh',
      '-rf',
      '~',
      '@',
      ';',
      '\n',
      'pip',
      'install',
      '-r',
      '=',
      '*',
      '{',
      '}',
      '#',
      'iex',
      'irm',
      '%',
      '$HOME',
    ];
    let seed = 42;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    for (let i = 0; i < 10_000; i++) {
      const n = 1 + Math.floor(rnd() * 12);
      const cmd = Array.from({ length: n }, () => atoms[Math.floor(rnd() * atoms.length)]).join(
        rnd() > 0.5 ? ' ' : '',
      );
      expect(() => parseCommand(cmd, ctx)).not.toThrow();
    }
  });
  it('parses a typical command in under 2 ms', () => {
    parseCommand('npm i lodash', ctx);
    const t = performance.now();
    for (let i = 0; i < 200; i++)
      parseCommand('FOO=1 npm i -D lodash@4 @types/node && pip install -U requests', ctx);
    expect((performance.now() - t) / 200).toBeLessThan(2);
  });
});
