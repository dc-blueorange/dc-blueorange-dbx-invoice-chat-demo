import { emptySnapshot, getClient, isAbortError, type ChatData, type DbxClient, type QueryResult, type QuerySpec, type WidgetSnapshot } from '@dbx-widgets/core';
import { h } from './dom.js';
import { baseStyles } from './styles.js';

/** Attributes every widget understands. */
export const COMMON_ATTRIBUTES = ['endpoint', 'heading', 'theme', 'locale', 'currency'] as const;

// Guard for SSR / non-DOM environments importing the bundle.
const HTMLElementBase = (typeof HTMLElement === 'undefined' ? class {} : HTMLElement) as typeof HTMLElement;

/**
 * Base class: shadow root, endpoint/client resolution, abortable loading, and consistent
 * loading / error / empty states. Subclasses implement `load()` and render into `this.content`.
 */
export abstract class DbxElement extends HTMLElementBase {
  /** Optional injected client (e.g. with custom headers). Defaults to a shared client for `endpoint`. */
  client?: DbxClient;

  protected readonly root: ShadowRoot;
  protected readonly frame: HTMLDivElement;
  protected readonly headingEl: HTMLHeadingElement;
  protected readonly content: HTMLDivElement;
  #controller: AbortController | undefined;
  #scheduled = false;
  #hasRendered = false;
  #snapshot: WidgetSnapshot | null = null;
  /** The load currently in flight, if any (cleared when it finishes, fails or is superseded). */
  #loading: AbortController | undefined;

  static styles = '';

  constructor() {
    super();
    this.root = this.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = baseStyles + (this.constructor as typeof DbxElement).styles;
    this.headingEl = h('h3', { class: 'heading', part: 'heading', hidden: true });
    this.content = h('div', { class: 'content', part: 'content' });
    this.frame = h('div', { class: 'card', part: 'card', 'aria-live': 'polite' }, this.headingEl, this.content);
    this.root.append(style, this.frame);
  }

  connectedCallback(): void {
    this.schedule();
  }

  disconnectedCallback(): void {
    this.#loading = undefined;
    this.#controller?.abort();
    this.#controller = undefined;
  }

  attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
    if (oldValue === newValue) return;
    this.onAttributeChange(name);
    if (this.isConnected && this.reloadsOn(name)) this.schedule();
  }

  /** Whether a change to this attribute requires re-querying (presentation-only attributes return false). */
  protected reloadsOn(_name: string): boolean {
    return true;
  }

  /** Hook for subclasses to reset internal state (e.g. page) when configuration changes. */
  protected onAttributeChange(_name: string): void {}

  /** Coalesce multiple attribute changes in the same task into a single reload. */
  protected schedule(): void {
    if (this.#scheduled) return;
    this.#scheduled = true;
    queueMicrotask(() => {
      this.#scheduled = false;
      if (this.isConnected) void this.refresh();
    });
  }

  /** Re-run the widget's queries now. Resolves once rendered (or failed). */
  async refresh(): Promise<void> {
    this.#controller?.abort();
    const controller = new AbortController();
    this.#controller = controller;
    this.#loading = controller;
    const heading = this.headingText();
    this.headingEl.textContent = heading ?? '';
    this.headingEl.hidden = !heading;
    this.frame.setAttribute('aria-busy', 'true');
    if (!this.#hasRendered) this.renderState('loading', 'Loading…');
    try {
      await this.load(controller.signal);
      if (controller.signal.aborted) return;
      this.#hasRendered = true;
      this.dispatchEvent(new CustomEvent('dbx-load', { bubbles: true, composed: true }));
    } catch (err) {
      if (controller.signal.aborted || isAbortError(err)) return;
      this.#hasRendered = false;
      const message = err instanceof Error ? err.message : String(err);
      this.renderState('error', message);
      this.dispatchEvent(new CustomEvent('dbx-error', { detail: { error: err }, bubbles: true, composed: true }));
    } finally {
      if (this.#loading === controller) this.#loading = undefined;
      if (this.#controller === controller) this.frame.setAttribute('aria-busy', 'false');
    }
  }

  protected abstract load(signal: AbortSignal): Promise<void>;

  /** Text for the card heading; null hides it. */
  protected headingText(): string | null {
    return this.attr('heading') ?? null;
  }

  protected getClientInstance(): DbxClient {
    return this.client ?? getClient(this.getAttribute('endpoint'));
  }

  /** Query via the client; a response that arrives after the request was superseded is discarded. */
  protected async query(spec: QuerySpec, signal: AbortSignal): Promise<QueryResult> {
    const result = await this.getClientInstance().query(spec, { signal });
    signal.throwIfAborted();
    return result;
  }

  /**
   * What this widget is showing right now, for `<dbx-chat>`: formatted values as the user sees them.
   * Null while it has nothing to show (first load, a reload in progress, or an error). A widget showing an empty-state
   * message reports that message with no rows, so stale data never outlives what is on screen.
   */
  snapshot(): WidgetSnapshot | null {
    // While a reload is pending or running, what is on screen belongs to the previous page, sort or
    // filters, so report nothing rather than old data under the new settings.
    if (this.#scheduled || this.#loading) return null;
    return this.#snapshot;
  }

  /**
   * What this widget contributes to a chat question. By default its snapshot; paged tables override
   * this to provide their first `pages` pages of rows instead of only the visible one.
   */
  async chatData(_pages: number, _signal?: AbortSignal): Promise<ChatData | null> {
    const snapshot = this.snapshot();
    return snapshot ? { snapshot } : null;
  }

  /** Subclasses call this after rendering data. */
  protected setSnapshot(snapshot: WidgetSnapshot | null): void {
    this.#snapshot = snapshot;
  }

  protected renderState(kind: 'loading' | 'error' | 'empty', message: string): void {
    this.#snapshot = kind === 'empty' ? emptySnapshot(this.localName, this.headingText() ?? undefined, message) : null;
    this.content.replaceChildren(h('div', { class: `state ${kind}`, part: `state ${kind}`, role: kind === 'error' ? 'alert' : null }, message));
  }

  /** Replace content after a successful load. */
  protected show(...nodes: Node[]): void {
    this.content.replaceChildren(...nodes);
  }

  protected attr(name: string): string | undefined {
    const v = this.getAttribute(name);
    return v === null || v.trim() === '' ? undefined : v.trim();
  }

  protected requireAttr(name: string): string {
    const v = this.attr(name);
    if (!v) throw new Error(`Missing required attribute "${name}"`);
    return v;
  }

  protected get formatOptions(): { locale?: string; currency?: string } {
    return { locale: this.attr('locale'), currency: this.attr('currency') };
  }
}

/** Define a custom element once (safe if the bundle is loaded twice). */
export function define(name: string, ctor: CustomElementConstructor): void {
  if (typeof customElements !== 'undefined' && !customElements.get(name)) customElements.define(name, ctor);
}
