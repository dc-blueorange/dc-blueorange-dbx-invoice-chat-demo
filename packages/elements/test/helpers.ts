import type { QueryResult, QuerySpec } from '@dbx-widgets/core';
import { vi } from 'vitest';

export type Reply = QueryResult | { status: number; body: unknown } | Promise<QueryResult | { status: number; body: unknown }> | (() => Promise<never>);

export const result = (columns: [string, string][], rows: QueryResult['rows'], truncated = false): QueryResult => ({
  columns: columns.map(([name, type]) => ({ name, type })),
  rows,
  truncated,
});

/** Install a fake global fetch that answers POST /query via `handler` and records every spec. */
export function installFetch(handler: (spec: QuerySpec, url: string) => Reply) {
  const specs: QuerySpec[] = [];
  const urls: string[] = [];
  const signals: (AbortSignal | undefined)[] = [];
  const fn = vi.fn(async (url: string, init: RequestInit = {}) => {
    const spec = JSON.parse(String(init.body)) as QuerySpec;
    specs.push(spec);
    urls.push(String(url));
    signals.push(init.signal ?? undefined);
    let reply = handler(spec, String(url));
    if (typeof reply === 'function') reply = await reply();
    const r = await reply;
    if ('status' in r) return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'Content-Type': 'application/json' } });
    return new Response(JSON.stringify(r), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  vi.stubGlobal('fetch', fn);
  return { fn, specs, urls, signals };
}

/** Let microtasks, fetch promises and re-renders settle. */
export async function flush(times = 4): Promise<void> {
  for (let i = 0; i < times; i++) await new Promise((r) => setTimeout(r, 0));
}

export async function mount<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string>): Promise<HTMLElementTagNameMap[K]> {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  document.body.append(el);
  await flush();
  return el;
}

export const shadow = (el: Element) => el.shadowRoot!;
export const text = (el: Element) => (el.shadowRoot!.querySelector('.card')?.textContent ?? '').replace(/\s+/g, ' ').trim();
