import { Hono } from 'hono';

import type { Env } from '../../env.js';
import { D1Client } from '../../db/d1.js';
import { parseSearchSourceMode } from '../../mcp/searchSource.js';
import { getSettings } from '../../services/settings.js';
import { readBody } from './request.js';

export const settings = new Hono<{ Bindings: Env }>();

async function serverInfo(env: Env) {
  const db = new D1Client(env.DB);
  const [current, brave] = await Promise.all([getSettings(db, env), db.getBraveKeys()]);
  return { ...current, braveSearchEnabled: brave.some(k => k.status === 'active') };
}

settings.get('/server-info', async c => c.json(await serverInfo(c.env)));

settings.get('/settings', async c => {
  const rows = await new D1Client(c.env.DB).getServerSettings();
  return c.json(Object.fromEntries(rows.map(row => [row.key, row.value])));
});

for (const [method, path] of [['PUT', '/settings'], ['PATCH', '/server-info']] as const) {
  settings.on(method, path, async c => {
    const values = await readBody(c);
    if (!values) return c.json({ error: 'Invalid request parameters' }, 400);
    const updates: [string, string][] = [];
    for (const [key, value] of Object.entries(values)) {
      if (key === 'tavilyKeySelectionStrategy' && value !== 'round_robin' && value !== 'random') {
        return c.json({ error: 'Invalid tavilyKeySelectionStrategy' }, 400);
      }
      if (key === 'searchSourceMode' && parseSearchSourceMode(value) !== value) {
        return c.json({ error: 'Invalid searchSourceMode' }, 400);
      }
      if (key === 'researchEnabled') {
        const enabled = path === '/settings' ? value === 'true' || value === 'false' : typeof value === 'boolean';
        if (!enabled) return c.json({ error: 'Invalid researchEnabled' }, 400);
        updates.push([key, String(value)]);
        continue;
      }
      if (path === '/server-info' && key !== 'tavilyKeySelectionStrategy' && key !== 'searchSourceMode') continue;
      if (typeof value !== 'string') return c.json({ error: 'Invalid setting' }, 400);
      updates.push([key, value]);
    }
    await new D1Client(c.env.DB).saveSettings(updates);
    return path === '/settings' ? c.json({ success: true }) : c.json({ ok: true, ...await serverInfo(c.env) });
  });
}
