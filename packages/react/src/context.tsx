import { createClient, getClient, isAbortError, type DbxClient, type QueryResult, type QuerySpec } from '@dbx-widgets/core';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

interface DbxContextValue {
  client: DbxClient;
  injectStyles: boolean;
}

const DbxContext = createContext<DbxContextValue | null>(null);

export interface DbxProviderProps {
  /** Proxy API base URL (default "/api/dbx", or window.DbxWidgets.config.endpoint). */
  endpoint?: string;
  /** Use a custom client instead, e.g. createClient({ endpoint, headers }). */
  client?: DbxClient;
  /** Set false to ship your own CSS instead of the built-in styles. */
  injectStyles?: boolean;
  children?: ReactNode;
}

export function DbxProvider({ endpoint, client, injectStyles = true, children }: DbxProviderProps) {
  const value = useMemo<DbxContextValue>(
    () => ({ client: client ?? createClient({ endpoint }), injectStyles }),
    [client, endpoint, injectStyles],
  );
  return <DbxContext.Provider value={value}>{children}</DbxContext.Provider>;
}

/** The client from the nearest DbxProvider, or a shared default client. */
export function useDbxClient(): DbxClient {
  return useContext(DbxContext)?.client ?? getClient();
}

export function useDbxStylesEnabled(): boolean {
  return useContext(DbxContext)?.injectStyles ?? true;
}

export interface DbxQueryState {
  data: QueryResult | undefined;
  error: Error | undefined;
  loading: boolean;
  /** Re-run the query. */
  refetch: () => void;
}

/**
 * Run a QuerySpec through the proxy. Pass `null` to skip. Re-runs when the spec's content changes
 * (deep-compared via JSON), aborts the previous request, and never applies a stale response.
 */
export function useDbxQuery(spec: QuerySpec | null): DbxQueryState {
  const client = useDbxClient();
  const key = spec ? JSON.stringify(spec) : null;
  const [state, setState] = useState<{ key: string | null; data?: QueryResult; error?: Error; loading: boolean }>({ key: null, loading: spec !== null });
  const [nonce, setNonce] = useState(0);
  const specRef = useRef(spec);
  specRef.current = spec;

  useEffect(() => {
    if (key === null) {
      setState({ key, loading: false });
      return;
    }
    const controller = new AbortController();
    // Keep showing the previous data (dimmed) while the new request runs.
    setState((s) => ({ key, data: s.data, loading: true }));
    client
      .query(specRef.current as QuerySpec, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setState({ key, data, loading: false });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        setState({ key, error: err instanceof Error ? err : new Error(String(err)), loading: false });
      });
    return () => controller.abort();
  }, [client, key, nonce]);

  const refetch = useCallback(() => setNonce((n) => n + 1), []);
  return { data: state.data, error: state.error, loading: state.loading, refetch };
}
