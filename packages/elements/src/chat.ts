import {
  appendTurns,
  chatAvailability,
  conversationBytes,
  DbxError,
  getClient,
  isAbortError,
  limitSnapshots,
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
.msg { padding: 8px 10px; border-radius: 8px; white-space: pre-wrap; overflow-wrap: anywhere; max-width: 92%; }
.msg.user { align-self: flex-end; background: var(--_accent); color: #fff; }
.msg.assistant { align-self: flex-start; background: var(--_subtle); border: 1px solid var(--_border); }
.msg.note { align-self: center; color: var(--_muted); font-size: 12px; background: none; padding: 2px 4px; }
.msg.error { align-self: flex-start; color: var(--_bad); font-size: 13px; background: none; padding: 2px 0; }
.msg.pending { color: var(--_muted); }
.msg.pending::after { content: "…"; }
form { display: flex; gap: 8px; align-items: flex-end; }
textarea {
  flex: 1; resize: vertical; min-height: 40px; max-height: 160px; font: inherit; color: inherit; background: var(--_surface);
  border: 1px solid var(--_border); border-radius: 6px; padding: 8px;
}
textarea:focus-visible { outline: 2px solid var(--_accent); outline-offset: 1px; }
.actions { display: flex; gap: 6px; }
.btn.primary { background: var(--_accent); color: #fff; border-color: var(--_accent); }
.btn.primary:hover:not(:disabled) { color: #fff; filter: brightness(1.08); }
.foot { display: flex; justify-content: space-between; align-items: center; gap: 8px; color: var(--_muted); font-size: 12px; }
.unavailable { color: var(--_muted); padding: 12px 4px; }
`;

/**
 * `<dbx-chat heading="Ask about this page" scope="#dashboard">`
 *
 * Lets the user ask questions about data the page's dbx widgets have already loaded. It sends the
 * widgets' snapshots (what they display) with the question; the proxy's /chat route never runs
 * queries, and asks for other data get a fixed reply. Widgets are found with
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
  readonly #form: HTMLFormElement;
  #history: ChatTurn[] = [];
  #pending: AbortController | undefined;
  /** Bumped by clear(), so a request cancelled by Clear leaves no note behind. */
  #generation = 0;
  #available = false;
  /** Bumped by each availability check; a check that is no longer the latest drops its result. */
  #check = 0;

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
    this.#note = h('span', { class: 'note' });
    this.#form = h('form', { part: 'form' }, this.#input, h('div', { class: 'actions' }, this.#send, this.#cancel));
    this.#form.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.ask(this.#input.value);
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
  }

  attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
    if (oldValue === newValue) return;
    if (name === 'endpoint' && this.isConnected) this.#targetChanged();
    this.#render();
  }

  /** The endpoint or client changed: the pending answer and the availability belong to the old one. */
  #targetChanged(): void {
    this.#pending?.abort();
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
  }

  /** The snapshots the next question would send: every dbx widget under `scope` that is showing something. */
  collectSnapshots(): WidgetSnapshot[] {
    const selector = this.getAttribute('scope')?.trim();
    let scope: ParentNode = document;
    try {
      if (selector) scope = document.querySelector(selector) ?? document;
    } catch {
      // An invalid selector must not break the chat: fall back to the whole document.
    }
    const out: WidgetSnapshot[] = [];
    for (const el of scope.querySelectorAll('*')) {
      if (el instanceof DbxElement) {
        const snap = el.snapshot();
        if (snap) out.push(snap);
      }
    }
    return out;
  }

  /** Ask a question about the page. Resolves when answered (or failed); ignored while another is pending. */
  async ask(question: string): Promise<void> {
    const q = question.trim();
    if (!q || this.#pending || !this.#available) return;
    const client = this.#client();
    if (!client.chat) return;
    const history = this.#history;
    const context = limitSnapshots(this.collectSnapshots(), conversationBytes(q, history));
    const controller = new AbortController();
    const generation = this.#generation;
    this.#pending = controller;
    this.#input.value = '';
    this.#append('user', q);
    const pending = this.#append('assistant pending', 'Thinking');
    this.#setBusy(true);
    try {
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
      this.#note.textContent = this.#widgetNote(context.length);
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
      this.#body.replaceChildren(this.#log, this.#form, h('div', { class: 'foot' }, this.#note, this.#clear));
      this.#note.textContent = this.#widgetNote(this.collectSnapshots().length);
    } else {
      const retry = status.retry ? h('button', { type: 'button', class: 'btn', 'data-action': 'retry', onclick: () => void this.#checkAvailability() }, 'Retry') : null;
      this.#body.replaceChildren(h('div', { class: 'unavailable', role: 'status', part: 'unavailable' }, status.message, retry ? ' ' : '', retry));
    }
    this.#setBusy(Boolean(this.#pending));
  }

  #widgetNote(n: number): string {
    return `Answers use data from ${n} widget${n === 1 ? '' : 's'} on this page.`;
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
  }

  #render(): void {
    const heading = this.getAttribute('heading')?.trim();
    this.#heading.textContent = heading ?? '';
    this.#heading.hidden = !heading;
    this.#input.placeholder = this.getAttribute('placeholder') ?? 'Ask about the data on this page';
  }
}
