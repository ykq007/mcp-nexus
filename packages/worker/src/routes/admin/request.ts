import type { Context } from 'hono';
import type { Env } from '../../env.js';
import { isObject } from '../../utils/validation.js';

export type AdminContext = Context<{ Bindings: Env }>;

export async function readBody(c: AdminContext) {
  const body: unknown = await c.req.json<unknown>().catch(() => null);
  return isObject(body) ? body : null;
}
