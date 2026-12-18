import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { badRequest } from '../lib/errors.js';

export function parse<S extends z.ZodType>(schema: S, data: unknown): z.infer<S> {
  const r = schema.safeParse(data);
  if (!r.success) throw badRequest('VALIDATION', 'The request is not valid.', { issues: r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
  return r.data;
}

export const idemKey = (req: FastifyRequest) => (typeof req.headers['idempotency-key'] === 'string' ? (req.headers['idempotency-key'] as string) : undefined);
export const authHeader = (req: FastifyRequest) => req.headers.authorization;
