import { execFile, type ExecFileException } from 'node:child_process';
import { readFile, realpath, stat } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';

// Chosen by a model that has read untrusted code, so every value is checked before use.
interface ToolArguments {
  pattern?: unknown;
  path?: unknown;
  startLine?: unknown;
}

interface RequestParams {
  protocolVersion?: string;
  name?: string;
  arguments?: ToolArguments;
}

interface Request {
  id?: number | string;
  method: string;
  params?: RequestParams;
}

const annotations = { readOnlyHint: true };
const patternSchema = {
  type: 'object',
  properties: { pattern: { type: 'string' } },
  required: ['pattern'],
};

const allTools = [
  {
    name: 'grep',
    description:
      'Search tracked files with an extended regular expression. Returns path:line:text per match.',
    inputSchema: patternSchema,
    annotations,
  },
  {
    name: 'glob',
    description: 'List tracked files that match a glob such as src/**/*.ts, one path per line.',
    inputSchema: patternSchema,
    annotations,
  },
  {
    name: 'read',
    description: 'Read a file. Each line is returned as its number, a tab and its text.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative to the repository root' },
        startLine: { type: 'integer', minimum: 1, default: 1 },
      },
      required: ['path'],
    },
    annotations,
  },
];

const [, , clonePath, toolNames] = process.argv;
const allowedNames = toolNames.split(',');
const tools = allTools.filter(({ name }) => allowedNames.includes(name));

const resultByteLimit = 100_000;
const fileByteLimit = 10_000_000;

function cutToLimit(
  lines: string[],
  howToContinue: (keptLines: number, isCutInside: boolean) => string
): string {
  let byteCount = 0;
  let keptLines = 0;

  for (const line of lines) {
    byteCount += Buffer.byteLength(line) + 1;
    if (byteCount > resultByteLimit) {
      break;
    }
    keptLines += 1;
  }

  if (keptLines === lines.length) {
    return lines.join('\n');
  }

  // A first line over the limit is cut inside; otherwise `read` would name the same startLine forever.
  const kept =
    keptLines === 0
      ? [Buffer.from(lines[0]).subarray(0, resultByteLimit).toString()]
      : lines.slice(0, keptLines);

  const notice = `[cut at ${resultByteLimit} bytes; ${howToContinue(kept.length, keptLines === 0)}]`;

  return [...kept, notice].join('\n');
}

const execFileAsync = promisify(execFile);

async function git(...args: string[]): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['-C', clonePath, '-c', 'core.quotePath=false', ...args],
      { timeout: 10_000 }
    );

    return stdout.split('\n').slice(0, -1);
  } catch (error) {
    const failure = error as ExecFileException;

    // The buffer holds more than a result may, so what git printed so far is enough to cut from.
    if (failure.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      return (failure.stdout ?? '').split('\n');
    }

    if (failure.killed) {
      throw new Error('git took longer than 10 seconds', { cause: error });
    }

    // git grep exits 1 when nothing matches.
    if (failure.code === 1) {
      return [];
    }

    throw new Error('git failed; the pattern may be invalid', { cause: error });
  }
}

async function read({ path, startLine = 1 }: ToolArguments): Promise<string> {
  if (typeof path !== 'string') {
    throw new Error('path must be a string');
  }

  if (typeof startLine !== 'number' || !Number.isInteger(startLine) || startLine < 1) {
    throw new Error('startLine must be a positive integer');
  }

  const rootPath = await realpath(clonePath);
  const filePath = await realpath(resolve(rootPath, path)).catch(() => undefined);

  // One message for both, so a role can't learn which files exist outside the clone.
  if (!filePath?.startsWith(rootPath + sep)) {
    throw new Error('no such file in the repository');
  }

  if ((filePath + sep).startsWith(join(rootPath, '.git') + sep)) {
    throw new Error('.git is not readable');
  }

  if ((await stat(filePath)).size > fileByteLimit) {
    throw new Error(`the file is over ${fileByteLimit} bytes`);
  }

  const lines = (await readFile(filePath, 'utf8')).replace(/\n$/, '').split('\n');

  if (startLine > lines.length) {
    throw new Error(`the last line of the file is ${lines.length}`);
  }

  return cutToLimit(
    lines.map((line, index) => `${index + 1}\t${line}`).slice(startLine - 1),
    (keptLines, isCutInside) => {
      const nextStartLine = startLine + keptLines;
      const readOn = `call read with startLine ${nextStartLine}`;

      if (!isCutInside) {
        return `${readOn} for the rest`;
      }

      const lost = `the rest of line ${startLine} can't be read`;

      return nextStartLine > lines.length ? lost : `${lost}; ${readOn} for the lines after it`;
    }
  );
}

async function runTool({ name, arguments: args = {} }: RequestParams): Promise<string> {
  if (!tools.some((tool) => tool.name === name)) {
    throw new Error(`unknown tool: ${name}`);
  }

  if (name === 'read') {
    return read(args);
  }

  if (typeof args.pattern !== 'string') {
    throw new Error('pattern must be a string');
  }

  const lines =
    name === 'grep'
      ? await git('grep', '-naE', '-e', args.pattern)
      : await git('ls-files', '--', `:(glob)${args.pattern}`);

  return cutToLimit(lines, () => 'narrow the pattern to see the rest') || 'no matches';
}

// Errors from Node carry a code, and their message can hold the clone's path.
function describeFailure({ code, message }: NodeJS.ErrnoException): string {
  return code ? `failed with ${code}` : message;
}

async function callTool(params: RequestParams): Promise<object> {
  try {
    return { content: [{ type: 'text', text: await runTool(params) }] };
  } catch (error) {
    return { content: [{ type: 'text', text: describeFailure(error as Error) }], isError: true };
  }
}

async function answer({ method, params = {} }: Request): Promise<object> {
  switch (method) {
    case 'initialize':
      return {
        result: {
          protocolVersion: params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'repo', version: '1' },
        },
      };
    case 'ping':
      return { result: {} };
    case 'tools/list':
      return { result: { tools } };
    case 'tools/call':
      return { result: await callTool(params) };
    default:
      return { error: { code: -32601, message: `unknown method: ${method}` } };
  }
}

async function handle(line: string): Promise<void> {
  const request = JSON.parse(line) as Request;

  if (request.id === undefined) {
    return;
  }

  const reply = { jsonrpc: '2.0', id: request.id, ...(await answer(request)) };
  process.stdout.write(`${JSON.stringify(reply)}\n`);
}

let pending = '';
process.stdin.setEncoding('utf8').on('data', (chunk: string) => {
  const lines = (pending + chunk).split('\n');
  pending = lines.pop() ?? '';
  lines.forEach((line) => handle(line).catch((error) => process.stderr.write(`${error}\n`)));
});
