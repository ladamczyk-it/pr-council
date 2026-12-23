import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

// Only PATH: a git hook's GIT_DIR would point these commands at this repository.
const env = { PATH: process.env.PATH };

interface Reply {
  id: number;
  error?: { code: number };
  result?: {
    tools?: { name: string }[];
    isError?: boolean;
    content?: { text: string }[];
  };
}

let workspace: string;
let clonePath: string;
let server: ChildProcessWithoutNullStreams;
let replies: AsyncIterator<string>;

const start = (tools = 'grep,glob,read', path = clonePath): void => {
  server = spawn(process.execPath, ['src/adapters/repo-mcp.ts', path, tools], { env });
  replies = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
};

const request = async (method: string, params: object = {}): Promise<Reply> => {
  server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })}\n`);
  const { value } = await replies.next();

  return JSON.parse(value) as Reply;
};

const callTool = async (name: string, args: object) => {
  const { result } = await request('tools/call', { name, arguments: args });

  return { isError: result?.isError ?? false, text: result?.content?.[0].text ?? '' };
};

beforeAll(() => {
  workspace = mkdtempSync(join(tmpdir(), 'repo-mcp-'));
  clonePath = join(workspace, 'clone');
  mkdirSync(join(clonePath, 'src'), { recursive: true });
  writeFileSync(join(clonePath, 'README.md'), 'first\nsecond\n');
  writeFileSync(join(clonePath, 'src/deep.ts'), 'export const needle = 1;\n');
  writeFileSync(
    join(clonePath, 'big.txt'),
    Array.from({ length: 60_000 }, (_, index) => `line ${index + 1}\n`).join('')
  );
  writeFileSync(join(workspace, 'outside.txt'), 'secret\n');
  symlinkSync('../outside.txt', join(clonePath, 'link.txt'));
  mkdirSync(join(workspace, 'clone-other'));
  writeFileSync(join(workspace, 'clone-other/file.txt'), 'secret\n');
  writeFileSync(join(clonePath, 'minified.js'), `${'x'.repeat(150_000)}\nafter\n`);
  writeFileSync(join(clonePath, 'oneline.js'), `${'y'.repeat(150_000)}\n`);
  writeFileSync(join(clonePath, 'zażółć.md'), 'text\n');
  writeFileSync(join(clonePath, '.gitattributes'), 'marked.txt -diff\n');
  writeFileSync(join(clonePath, 'marked.txt'), 'thimble\n');
  writeFileSync(join(clonePath, 'nul.txt'), 'bodkin\0\n');
  execFileSync('git', ['init', '-q', clonePath], { env });
  execFileSync('git', ['-C', clonePath, 'add', '.'], { env });

  // Sparse, and left out of git, which would hash every byte.
  for (const [name, size] of [
    ['over-limit.bin', 10_000_001],
    ['over-node-limit.bin', 3 * 1024 ** 3],
  ] as const) {
    writeFileSync(join(clonePath, name), '');
    truncateSync(join(clonePath, name), size);
  }
});

afterEach(() => {
  server.kill();
});

afterAll(() => {
  rmSync(workspace, { recursive: true, force: true });
});

describe('repository server', () => {
  it('answers initialize with the protocol version of the client', async () => {
    start();

    const { result } = await request('initialize', { protocolVersion: '2025-06-18' });

    expect(result).toMatchObject({ protocolVersion: '2025-06-18', capabilities: { tools: {} } });
  });

  it('lists only the tools it was started with', async () => {
    start('grep,read');

    const { result } = await request('tools/list');

    expect(result?.tools?.map(({ name }) => name)).toStrictEqual(['grep', 'read']);
  });

  it('refuses a tool it was not started with', async () => {
    start('grep,read');

    const result = await callTool('glob', { pattern: '**' });

    expect(result.isError).toBe(true);
  });

  it('answers an unknown method with a JSON-RPC error', async () => {
    start();

    const { error } = await request('resources/list');

    expect(error?.code).toBe(-32601);
  });

  it.each([
    ['returns path, line number and text', 'needle', 'src/deep.ts:1:export const needle = 1;'],
    ['says when nothing matches', 'absent', 'no matches'],
    ['never reads a pattern as an option', '--help', 'no matches'],
    ['searches a file that .gitattributes marks as binary', 'thimble', 'marked.txt:1:thimble'],
    ['searches a file that holds a NUL byte', 'bodkin', 'nul.txt:1:bodkin\0'],
  ])('grep %s', async (_title, pattern, text) => {
    start();

    const result = await callTool('grep', { pattern });

    expect(result).toStrictEqual({ isError: false, text });
  });

  it('reports an invalid pattern and keeps serving', async () => {
    start();

    const invalid = await callTool('grep', { pattern: '(' });
    const next = await callTool('grep', { pattern: 'needle' });

    expect(invalid.isError).toBe(true);
    expect(next.text).toContain('src/deep.ts');
  });

  it('lists tracked files that match a glob', async () => {
    start();

    const result = await callTool('glob', { pattern: 'src/**' });

    expect(result).toStrictEqual({ isError: false, text: 'src/deep.ts' });
  });

  it('reads a file with numbered lines', async () => {
    start();

    const result = await callTool('read', { path: 'README.md' });

    expect(result).toStrictEqual({ isError: false, text: '1\tfirst\n2\tsecond' });
  });

  it('reads from the requested line', async () => {
    start();

    const result = await callTool('read', { path: 'README.md', startLine: 2 });

    expect(result).toStrictEqual({ isError: false, text: '2\tsecond' });
  });

  it('cuts a large file and names the line to continue from', async () => {
    start();

    const { text } = await callTool('read', { path: 'big.txt' });
    const lines = text.split('\n');
    const notice = lines.pop();
    const startLine = Number(/startLine (\d+)/.exec(`${notice}`)?.[1]);
    const next = await callTool('read', { path: 'big.txt', startLine });

    expect(Buffer.byteLength(lines.join('\n'))).toBeLessThanOrEqual(100_000);
    expect(lines.at(-1)).toBe(`${startLine - 1}\tline ${startLine - 1}`);
    expect(next.text.split('\n')[0]).toBe(`${startLine}\tline ${startLine}`);
  });

  it('exits when its stdin closes', async () => {
    start();
    await request('ping');

    server.stdin.end();
    const [exitCode] = await once(server, 'exit');

    expect(exitCode).toBe(0);
  });

  it('answers ping', async () => {
    start();

    const { result } = await request('ping');

    expect(result).toStrictEqual({});
  });

  it('ignores messages without an id', async () => {
    start();
    server.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');

    const reply = await request('ping');

    expect(reply).toStrictEqual({ jsonrpc: '2.0', id: 1, result: {} });
  });

  it('keeps serving after a line that is not JSON', async () => {
    start();
    server.stdin.write('not json\n');
    // The first ping can share a chunk with the bad line and be answered before a crash.
    await request('ping');

    const { result } = await request('ping');

    expect(result).toStrictEqual({});
  });

  it('cuts a grep with more output than git may buffer', async () => {
    start();

    const { isError, text } = await callTool('grep', { pattern: '^line' });
    const lines = text.split('\n');

    expect(isError).toBe(false);
    expect(lines[0]).toBe('big.txt:1:line 1');
    expect(lines.at(-1)).toMatch(/^\[cut at 100000 bytes/);
    expect(Buffer.byteLength(lines.slice(0, -1).join('\n'))).toBeLessThanOrEqual(100_000);
  });

  it('moves past a line that is longer than a whole result', async () => {
    start();

    const { text } = await callTool('read', { path: 'minified.js' });

    expect(text).toMatch(/^1\tx+\n\[cut at 100000 bytes; .*startLine 2 /);
    expect(Buffer.byteLength(text.split('\n')[0])).toBeLessThanOrEqual(100_000);
  });

  it('says the rest of a single line cannot be read and names no startLine', async () => {
    start();

    const { text } = await callTool('read', { path: 'oneline.js' });
    const [, notice] = text.split('\n');

    expect(notice).toContain("the rest of line 1 can't be read");
    expect(notice).not.toContain('startLine');
  });

  it('says a cut first line cannot be read further and names the next line', async () => {
    start();

    const { text } = await callTool('read', { path: 'minified.js' });
    const [, notice] = text.split('\n');

    expect(notice).toContain("the rest of line 1 can't be read");
    expect(notice).toContain('startLine 2 ');
  });

  it('lists a non-ASCII path the way read accepts it', async () => {
    start();

    const { text } = await callTool('glob', { pattern: 'za*.md' });

    expect(text).toBe('zażółć.md');
  });
});

describe('repository server refusals', () => {
  it.each([
    ['a path outside the clone', '../outside.txt', 'secret'],
    ['a symlink that leaves the clone', 'link.txt', 'secret'],
    ['a sibling that shares the name prefix of the clone', '../clone-other/file.txt', 'secret'],
    ['a file under .git', '.git/config', '[core]'],
  ])('refuses to read %s', async (_title, path, fileText) => {
    start();

    const result = await callTool('read', { path });

    expect(result.isError).toBe(true);
    expect(result.text).not.toContain(fileText);
  });

  it('does not reveal whether a path outside the clone exists', async () => {
    start();

    const existing = await callTool('read', { path: '../outside.txt' });
    const missing = await callTool('read', { path: '../absent.txt' });

    expect(missing).toStrictEqual(existing);
  });

  it.each([
    ['grep', { pattern: '(' }],
    ['glob', { pattern: '../*' }],
    ['read', { path: 'absent.txt' }],
    ['read', { path: 'nul\0byte' }],
    ['read', { path: 'src' }],
  ])('keeps the path of the clone out of the error: %s %j', async (name, args) => {
    start();

    const result = await callTool(name, args);

    expect(result.isError).toBe(true);
    expect(result.text).not.toBe('');
    expect(result.text).not.toContain(workspace);
  });

  it.each([
    ['grep', { pattern: 'needle' }],
    ['glob', { pattern: '**' }],
    ['read', { path: 'README.md' }],
  ])('keeps the path of a clone that is gone out of the error: %s', async (name, args) => {
    start(undefined, join(workspace, 'gone'));

    const result = await callTool(name, args);

    expect(result.isError).toBe(true);
    expect(result.text).not.toBe('');
    expect(result.text).not.toContain(workspace);
  });

  // Node refuses to load 3 GiB with its own error, so the limit in the text proves nothing was loaded.
  it.each(['over-limit.bin', 'over-node-limit.bin'])(
    'refuses to load %s and keeps serving',
    async (path) => {
      start();

      const refused = await callTool('read', { path });
      const next = await callTool('read', { path: 'README.md' });

      expect(refused.isError).toBe(true);
      expect(refused.text).toContain('10000000 bytes');
      expect(next.text).toBe('1\tfirst\n2\tsecond');
    }
  );

  it.each([
    ['glob', {}],
    ['read', { path: 'README.md', startLine: 0 }],
    ['read', { path: 'README.md', startLine: '2' }],
    ['read', { path: 'README.md', startLine: 3 }],
  ])('refuses invalid arguments: %s %j', async (name, args) => {
    start();

    const result = await callTool(name, args);

    expect(result.isError).toBe(true);
  });
});
