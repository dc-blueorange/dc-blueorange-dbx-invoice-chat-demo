import {
  appendTurns,
  CHAT_PAGES,
  chatAvailability,
  chatContext,
  coverageNote,
  fallbackChatData,
  DbxError,
  getClient,
  isAbortError,
  type ChatData,
  type ChatResponse,
  type ChatTurn,
  type DbxClient,
  type WidgetSnapshot,
} from '@dbx-widgets/core';
import { DbxElement } from './base.js';
import { h } from './dom.js';
import { baseStyles } from './styles.js';

const HTMLElementBase = (typeof HTMLElement === 'undefined' ? class {} : HTMLElement) as typeof HTMLElement;

const chatStyles = /* css */ `
.chat { display: flex; flex-direction: column; gap: 10px; }
.log { display: flex; flex-direction: column; gap: 8px; max-height: var(--dbx-chat-height, 360px); overflow-y: auto; }
.log:empty { display: none; }
.msg { padding: 8px 10px; border-radius: min(8px, var(--_radius)); white-space: pre-wrap; overflow-wrap: anywhere; max-width: 92%; }
.msg.user { align-self: flex-end; background: var(--_accent); color: var(--dbx-accent-ink, #fff); }
.msg.assistant { align-self: flex-start; background: var(--_subtle); border: 1px solid var(--_border); }
.msg.note { align-self: center; color: var(--_muted); font-size: 12px; background: none; padding: 2px 4px; }
.msg.error { align-self: flex-start; color: var(--_bad); font-size: 13px; background: none; padding: 2px 0; }
.msg.pending { color: var(--_muted); }
.msg.pending::after { content: "…"; }
form { display: flex; gap: 8px; align-items: flex-end; }
textarea {
  flex: 1; resize: vertical; min-height: 40px; max-height: 160px; font: inherit; color: inherit; background: var(--_surface);
  border: 1px solid var(--_border); border-radius: min(6px, var(--_radius)); padding: 8px;
}
textarea:focus-visible { outline: 2px solid var(--_accent); outline-offset: 1px; }
.actions { display: flex; gap: 6px; }
.btn.primary { background: var(--_accent); color: var(--dbx-accent-ink, #fff); border-color: var(--_accent); }
.btn.primary:hover:not(:disabled) { color: var(--dbx-accent-ink, #fff); filter: brightness(1.08); }
.foot { display: flex; justify-content: space-between; align-items: center; gap: 8px; color: var(--_muted); font-size: 12px; }
.unavailable { color: var(--_muted); padding: 12px 4px; }
.foot .btns { display: flex; gap: 6px; flex-shrink: 0; }
`;

/**
 * `<dbx-chat heading="Ask about this page" scope="#dashboard">`
 *
 * Lets the user ask questions about data the page's dbx widgets have loaded. It sends what each
 * widget displays with the question; lists send their first 20 batches of rows, and at least every
 * row they have loaded (fetched through the normal query route), and "Fetch more rows" extends that. The proxy's /chat route
 * never runs queries, and asks for other data get a fixed reply. Widgets are found with
 * `scope.querySelectorAll` (default: the whole document), so widgets inside other components'
 * shadow roots, and React widgets, are not included.
 */
export class DbxChat extends HTMLElementBase {
  #clientOverride: DbxClient | undefined;

  /** Optional injected client. Defaults to a shared client for `endpoint`. */
  get client(): DbxClient | undefined {
    return this.#clientOverride;
  }

  set client(value: DbxClient | undefined) {
    if (value === this.#clientOverride) return;
    this.#clientOverride = value;
    if (this.isConnected) this.#targetChanged();
  }

  static get observedAttributes(): string[] {
    return ['endpoint', 'heading', 'placeholder', 'theme'];
  }

  readonly #root: ShadowRoot;
  readonly #heading: HTMLHeadingElement;
  readonly #body: HTMLDivElement;
  readonly #log: HTMLDivElement;
  readonly #input: HTMLTextAreaElement;
  readonly #send: HTMLButtonElement;
  readonly #cancel: HTMLButtonElement;
  readonly #clear: HTMLButtonElement;
  readonly #note: HTMLSpanElement;
  readonly #more: HTMLButtonElement;
  readonly #form: HTMLFormElement;
  #history: ChatTurn[] = [];
  #pending: AbortController | undefined;
  /** Bumped by clear(), so a request cancelled by Clear leaves no note behind. */
  #generation = 0;
  #available = false;
  /** Bumped by each availability check; a check that is no longer the latest drops its result. */
  #check = 0;
  /** Batches each list sends; "Fetch more rows" adds CHAT_PAGES. */
  #pages = CHAT_PAGES;
  /** A "fetch more" or focus prefetch in flight. */
  #fetching: AbortController | undefined;

  constructor() {
    super();
    this.#root = this.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = baseStyles + chatStyles;
    this.#heading = h('h3', { class: 'heading', part: 'heading', hidden: true });
    this.#log = h('div', { class: 'log', part: 'log', role: 'log', 'aria-live': 'polite', 'aria-label': 'Conversation' });
    this.#input = h('textarea', { name: 'question', rows: 2, maxlength: 1000, 'aria-label': 'Question about the data on this page', part: 'input' });
    this.#send = h('button', { type: 'submit', class: 'btn primary', 'data-action': 'send' }, 'Ask');
    this.#cancel = h('button', { type: 'button', class: 'btn', 'data-action': 'cancel', hidden: true, onclick: () => this.#pending?.abort() }, 'Cancel');
    this.#clear = h('button', { type: 'button', class: 'btn', 'data-action': 'clear', onclick: () => this.clear() }, 'Clear');
    this.#note = h('span', { class: 'note', part: 'note' });
    this.#more = h('button', { type: 'button', class: 'btn', 'data-action': 'more', hidden: true, onclick: () => void this.fetchMore() }, 'Fetch more rows');
    this.#form = h('form', { part: 'form' }, this.#input, h('div', { class: 'actions' }, this.#send, this.#cancel));
    this.#form.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.ask(this.#input.value);
    });
    // Warm the tables' chat data while the user types, and show what it covers.
    this.#input.addEventListener('focus', () => {
      if (!this.#pending && !this.#fetching) void this.#refreshCoverage();
    });
    this.#input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        void this.ask(this.#input.value);
      }
    });
    this.#body = h('div', { class: 'chat' });
    this.#root.append(style, h('div', { class: 'card', part: 'card' }, this.#heading, this.#body));
  }

  connectedCallback(): void {
    this.#render();
    void this.#checkAvailability();
  }

  disconnectedCallback(): void {
    this.#check++; // a check still in flight must not update a detached element
    this.#pending?.abort();
    this.#fetching?.abort();
  }

  attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
    if (oldValue === newValue) return;
    if (name === 'endpoint' && this.isConnected) this.#targetChanged();
    this.#render();
  }

  /** The endpoint or client changed: the pending answer and the availability belong to the old one. */
  #targetChanged(): void {
    this.#pending?.abort();
    this.#fetching?.abort();
    this.#available = false;
    this.#setBusy(Boolean(this.#pending));
    void this.#checkAvailability();
  }

  /** Completed question/answer turns (newest last). */
  get history(): ChatTurn[] {
    return [...this.#history];
  }

  /** Forget the conversation. */
  clear(): void {
    this.#generation++;
    this.#pending?.abort();
    this.#history = [];
    this.#log.replaceChildren();
    this.#fetching?.abort();
    this.#pages = CHAT_PAGES;
    this.#more.hidden = true;
    // The note described the data fetched for the old conversation (e.g. another customer's rows).
    this.#note.textContent = coverageNote(this.collectSnapshots().length, []).text;
  }

  /** Batches each list currently sends (20, then +20 per "Fetch more rows"). */
  get pages(): number {
    return this.#pages;
  }

  /** The dbx widgets under `scope`. */
  #widgets(): DbxElement[] {
    const selector = this.getAttribute('scope')?.trim();
    let scope: ParentNode = document;
    try {
      if (selector) scope = document.querySelector(selector) ?? document;
    } catch {
      // An invalid selector must not break the chat: fall back to the whole document.
    }
    return [...scope.querySelectorAll('*')].filter((el): el is DbxElement => el instanceof DbxElement);
  }

  /** What every dbx widget under `scope` is showing right now (the rows on screen only). */
  collectSnapshots(): WidgetSnapshot[] {
    return this.#widgets()
      .map((el) => el.snapshot())
      .filter((s): s is WidgetSnapshot => s !== null);
  }

  /**
   * What the next question would send: each widget's chat data, where lists provide their first
   * `pages` batches (and every row loaded). A list whose fetch fails contributes its rows on screen instead.
   */
  async collectChatData(signal?: AbortSignal): Promise<ChatData[]> {
    const pages = this.#pages;
    const items = await Promise.all(
      this.#widgets().map((el) =>
        el.chatData(pages, signal).catch((err: unknown) => {
          if (signal?.aborted || isAbortError(err)) throw err;
          const snapshot = el.snapshot();
          return snapshot ? fallbackChatData(snapshot) : null;
        }),
      ),
    );
    return items.filter((d): d is ChatData => d !== null);
  }

  /** Give the chat 20 more batches of every list that has more rows. */
  async fetchMore(): Promise<void> {
    if (this.#pending || this.#fetching) return;
    this.#pages += CHAT_PAGES;
    await this.#refreshCoverage();
  }

  async #refreshCoverage(): Promise<void> {
    const controller = new AbortController();
    this.#fetching = controller;
    this.#more.disabled = true;
    this.#more.textContent = 'Fetching…';
    try {
      const items = await this.collectChatData(controller.signal);
      if (!controller.signal.aborted) this.#showCoverage(chatContext(items, '', this.#history));
    } catch {
      // Aborted or failed: keep the previous note.
    } finally {
      if (this.#fetching === controller) this.#fetching = undefined;
      this.#more.textContent = 'Fetch more rows';
      this.#setBusy(Boolean(this.#pending));
    }
  }

  #showCoverage({ widgets, coverage }: ReturnType<typeof chatContext>): void {
    const note = coverageNote(widgets, coverage);
    this.#note.textContent = note.text;
    this.#more.hidden = !note.canFetchMore;
  }

  /** Ask a question about the page. Resolves when answered (or failed); ignored while another is pending. */
  async ask(question: string): Promise<void> {
    const q = question.trim();
    if (!q || this.#pending || !this.#available) return;
    const client = this.#client();
    if (!client.chat) return;
    // Let the page hold the question back (a usage limit, say): the question stays in the box.
    const go = this.dispatchEvent(new CustomEvent('dbx-chat-ask', { detail: { question: q }, bubbles: true, composed: true, cancelable: true }));
    if (!go) return;
    const history = this.#history;
    const controller = new AbortController();
    const generation = this.#generation;
    this.#fetching?.abort();
    this.#pending = controller;
    this.#input.value = '';
    this.#append('user', q);
    const pending = this.#append('assistant pending', 'Thinking');
    this.#setBusy(true);
    try {
      const prepared = chatContext(await this.collectChatData(controller.signal), q, history);
      const { context } = prepared;
      this.#showCoverage(prepared);
      const res: ChatResponse = await client.chat({ question: q, history, context }, { signal: controller.signal });
      pending.className = 'msg assistant';
      pending.textContent = res.answer;
      if (!res.refused) this.#history = appendTurns(this.#history, q, res.answer);
      this.dispatchEvent(new CustomEvent('dbx-chat-answer', { detail: { question: q, response: res }, bubbles: true, composed: true }));
    } catch (err) {
      pending.remove();
      // Cleared while pending: leave the emptied conversation empty.
      if (generation === this.#generation) {
        const cancelled = controller.signal.aborted || isAbortError(err);
        this.#append(cancelled ? 'note' : 'error', cancelled ? 'Cancelled.' : err instanceof DbxError || err instanceof Error ? err.message : String(err));
      }
    } finally {
      this.#pending = undefined;
      this.#setBusy(false);
    }
  }

  #client(): DbxClient {
    return this.client ?? getClient(this.getAttribute('endpoint'));
  }

  async #checkAvailability(): Promise<void> {
    const check = ++this.#check;
    const client = this.#client();
    let health = null;
    if (client.chat) {
      try {
        health = await client.health();
      } catch {
        health = null;
      }
    }
    // A later check (endpoint/client change, Retry, reconnect) or a disconnect supersedes this one.
    if (check !== this.#check) return;
    const status = chatAvailability(health, Boolean(client.chat));
    this.#available = status.available;
    if (status.available) {
      this.#body.replaceChildren(this.#log, this.#form, h('div', { class: 'foot' }, this.#note, h('div', { class: 'btns' }, this.#more, this.#clear)));
      this.#note.textContent = coverageNote(this.collectSnapshots().length, []).text;
    } else {
      const retry = status.retry ? h('button', { type: 'button', class: 'btn', 'data-action': 'retry', onclick: () => void this.#checkAvailability() }, 'Retry') : null;
      this.#body.replaceChildren(h('div', { class: 'unavailable', role: 'status', part: 'unavailable' }, status.message, retry ? ' ' : '', retry));
    }
    this.#setBusy(Boolean(this.#pending));
  }

  #append(kind: string, text: string): HTMLDivElement {
    // textContent only: answers are model output and must never be parsed as HTML.
    const el = h('div', { class: `msg ${kind}` });
    el.textContent = text;
    this.#log.append(el);
    this.#log.scrollTop = this.#log.scrollHeight;
    return el;
  }

  #setBusy(busy: boolean): void {
    const off = busy || !this.#available;
    this.#input.disabled = off;
    this.#send.disabled = off;
    this.#clear.disabled = busy;
    this.#cancel.hidden = !busy;
    this.#more.disabled = busy || Boolean(this.#fetching);
  }

  #render(): void {
    const heading = this.getAttribute('heading')?.trim();
    this.#heading.textContent = heading ?? '';
    this.#heading.hidden = !heading;
    this.#input.placeholder = this.getAttribute('placeholder') ?? 'Ask about the data on this page';
  }
}
