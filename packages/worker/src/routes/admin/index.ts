import { Hono } from 'hono';

import type { Env } from '../../env.js';
import { adminAuth } from '../../middleware/adminAuth.js';
import { credits } from './credits.js';
import { keys } from './keys.js';
import { settings } from './settings.js';
import { tokens } from './tokens.js';
import { transfer } from './transfer.js';
import { usage } from './usage.js';

export const adminRouter = new Hono<{ Bindings: Env }>();
adminRouter.use('*', adminAuth);
adminRouter.route('/', settings);
adminRouter.route('/', keys);
adminRouter.route('/', credits);
adminRouter.route('/', tokens);
adminRouter.route('/', usage);
adminRouter.route('/', transfer);
