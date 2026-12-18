// Dev server endpoint for the stall recorder (src/shell/perf-recorder.ts): appends each
// session's records to artifacts/perf/<session>.jsonl, and serves pages with the Document
// Policy that lets the recorder sample JavaScript stacks (JS Self-Profiling API).
import { execFileSync } from 'node:child_process';
import { appendFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';

const SESSION = /^[\w-]{1,64}$/;
const LIMIT = 4 * 1024 * 1024;

function git(args: string[]): string | undefined {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return undefined;
  }
}

export function perfSink(): Plugin {
  let dir = '';
  const started = new Set<string>();
  return {
    name: 'inkbloom-perf-sink',
    apply: 'serve',
    configResolved(config) {
      dir = resolve(config.root, 'artifacts/perf');
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url !== '/__perf') {
          res.setHeader('Document-Policy', 'js-profiling');
          next();
          return;
        }
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end();
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        req.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size <= LIMIT) chunks.push(chunk);
        });
        req.on('end', () => {
          void (async () => {
            try {
              if (size > LIMIT) throw new Error('too large');
              const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { session?: unknown; records?: unknown };
              if (typeof body.session !== 'string' || !SESSION.test(body.session) || !Array.isArray(body.records))
                throw new Error('bad request');
              await mkdir(dir, { recursive: true });
              let lines = body.records.map((r) => JSON.stringify(r)).join('\n') + '\n';
              if (!started.has(body.session)) {
                started.add(body.session);
                const build = { type: 'build', commit: git(['rev-parse', '--short', 'HEAD']), dirty: !!git(['status', '--porcelain', '--', 'src']) };
                lines = JSON.stringify(build) + '\n' + lines;
              }
              await appendFile(resolve(dir, `${body.session}.jsonl`), lines);
              res.statusCode = 204;
              res.end();
            } catch (error) {
              res.statusCode = 400;
              res.end(String(error));
            }
          })();
        });
      });
    },
  };
}
