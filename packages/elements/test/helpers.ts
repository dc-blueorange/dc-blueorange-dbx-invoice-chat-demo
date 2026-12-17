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

/** Row queries (a list's batches), leaving out the one-row column probe and COUNT queries. */
export const rowSpecs = (specs: QuerySpec[]) => specs.filter((s) => !s.aggregates && s.offset !== undefined);

/**
 * A fake IntersectionObserver (jsdom has none). `trigger()` reports every observed target as in
 * view (or not), as a real observer does when the end of a list scrolls near.
 */
export function stubIntersectionObserver() {
  interface Rec {
    cb: IntersectionObserverCallback;
    options: IntersectionObserverInit | undefined;
    targets: Element[];
    live: boolean;
  }
  const observers: Rec[] = [];
  class FakeObserver {
    readonly rec: Rec;
    constructor(cb: IntersectionObserverCallback, options?: IntersectionObserverInit) {
      this.rec = { cb, options, targets: [], live: true };
      observers.push(this.rec);
    }
    observe(t: Element) {
      this.rec.targets.push(t);
    }
    unobserve(t: Element) {
      this.rec.targets = this.rec.targets.filter((x) => x !== t);
    }
    disconnect() {
      this.rec.live = false;
      this.rec.targets = [];
    }
    takeRecords() {
      return [];
    }
  }
  vi.stubGlobal('IntersectionObserver', FakeObserver);
  const live = () => observers.filter((o) => o.live && o.targets.length);
  const trigger = (isIntersecting = true) => {
    for (const o of live()) o.cb(o.targets.map((target) => ({ isIntersecting, target }) as unknown as IntersectionObserverEntry), {} as IntersectionObserver);
  };
  return { observers, live, trigger };
}
