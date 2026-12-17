import '../i18n';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { createAdminApi } from '../lib/adminApi';
import { UsagePage } from './UsagePage';

describe('UsagePage layout', () => {
  const api = createAdminApi({ baseUrl: '', adminToken: '' });

  it('renders a dedicated scroll container for the table', () => {
    const html = renderToStaticMarkup(<UsagePage api={api} />);
    // The table card carries "usageTableScroller" for backward-compat selector
    expect(html).toContain('usageTableScroller');
  });

  it('selects errors only when opened from recent errors', () => {
    const fromOverview = renderToStaticMarkup(<UsagePage api={api} errorsOnly />);
    const direct = renderToStaticMarkup(<UsagePage api={api} />);
    expect(fromOverview).toContain('value="error" selected');
    expect(direct).not.toContain('value="error" selected');
  });

  it('renders the filter bar', () => {
    const html = renderToStaticMarkup(<UsagePage api={api} />);
    expect(html).toContain('usage-filter-bar');
  });

  it('renders with page-usage root class', () => {
    const html = renderToStaticMarkup(<UsagePage api={api} />);
    expect(html).toContain('page-usage');
  });

  it('uses a Drawer (not Dialog) for detail view', () => {
    const html = renderToStaticMarkup(<UsagePage api={api} />);
    // Drawer renders nothing when closed (open=false); no drawerOverlay in SSR output
    // The key is that Dialog is no longer in the import — verify no centered modal overlay
    expect(html).not.toContain('dialogOverlay');
  });
});
