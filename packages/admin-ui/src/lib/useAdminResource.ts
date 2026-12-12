import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * Shared lifecycle for read-only registers. Keep the previous result while
 * refreshing, clear it on error, and only publish the latest request. Writes
 * must not use this hook: aborting a request cannot undo a server mutation.
 */
export function useAdminResource<T>(read: (signal: AbortSignal) => Promise<T>, empty: T) {
  const { t } = useTranslation('common');
  const initial = useRef(empty);
  const [data, setData] = useState<T>(empty);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const active = useRef<{ read: typeof read; request?: AbortController } | null>(null);

  const load = useCallback(async () => {
    // A mutation may finish after the component unmounts or the API changes.
    if (active.current?.read !== read) return;
    active.current.request?.abort();
    const request = new AbortController();
    active.current.request = request;
    setLoading(true);
    setError(null);
    try {
      const result = await read(request.signal);
      if (!request.signal.aborted) setData(result);
    } catch (reason) {
      if (request.signal.aborted) return;
      setError(reason instanceof Error ? reason.message : t('errors.unknownError'));
      setData(initial.current);
    } finally {
      if (active.current?.request === request) {
        active.current.request = undefined;
        setLoading(false);
        // If one branch of a parallel read failed, release any siblings.
        request.abort();
      }
    }
  }, [read, t]);

  useEffect(() => {
    active.current = { read };
    void load();
    return () => {
      active.current?.request?.abort();
      active.current = null;
    };
  }, [read, load]);

  return { data, error, loading, load };
}
