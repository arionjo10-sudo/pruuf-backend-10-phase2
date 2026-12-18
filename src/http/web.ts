import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';

const dir = fileURLToPath(new URL('../../web/', import.meta.url));

/** Only these files are ever served, so there is no path to traverse. */
const FILES: Record<string, { file: string; type: string }> = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/admin': { file: 'admin.html', type: 'text/html; charset=utf-8' },
  '/assets/app.css': { file: 'app.css', type: 'text/css; charset=utf-8' },
  '/assets/api.js': { file: 'api.js', type: 'text/javascript; charset=utf-8' },
  '/assets/citizen.js': { file: 'citizen.js', type: 'text/javascript; charset=utf-8' },
  '/assets/samples.js': { file: 'samples.js', type: 'text/javascript; charset=utf-8' },
  '/assets/format.js': { file: 'format.js', type: 'text/javascript; charset=utf-8' },
  '/assets/side.js': { file: 'side.js', type: 'text/javascript; charset=utf-8' },
  '/assets/notice.js': { file: 'notice.js', type: 'text/javascript; charset=utf-8' },
  '/assets/rules.js': { file: 'rules.js', type: 'text/javascript; charset=utf-8' },
  '/assets/lowband.js': { file: 'lowband.js', type: 'text/javascript; charset=utf-8' },
  '/assets/admin.css': { file: 'admin.css', type: 'text/css; charset=utf-8' },
  '/assets/admin.js': { file: 'admin.js', type: 'text/javascript; charset=utf-8' },
  '/assets/bank.js': { file: 'bank.js', type: 'text/javascript; charset=utf-8' },
  '/assets/bank.css': { file: 'bank.css', type: 'text/css; charset=utf-8' },
};

export function webRoutes(app: FastifyInstance) {
  app.get('/favicon.ico', async (_req, reply) => reply.code(204).send());
  for (const [url, f] of Object.entries(FILES)) {
    app.get(url, async (_req, reply) => {
      const body = await readFile(dir + f.file);
      return reply.header('content-type', f.type).header('cache-control', 'no-cache').send(body);
    });
  }
}
