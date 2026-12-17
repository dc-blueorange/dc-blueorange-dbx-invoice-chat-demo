import {
  appendTurns,
  CHAT_PAGES,
  chatAvailability,
  chatContext,
  coverageNote,
  isAbortError,
  type ChatResponse,
  type ChatTurn,
  type HealthInfo,
} from '@dbx-widgets/core';
import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useDbxChatData, useDbxClient, useDbxSnapshots } from './context.js';
import { Frame, type CommonProps } from './frame.js';

export interface DbxChatProps extends CommonProps {
  placeholder?: string;
  /** Called after each answer. */
  onAnswer?: (question: string, response: ChatResponse) => void;
  /**
   * Called just before a question is sent; return false to hold it back (a usage limit, say). The
   * question then stays in the box.
   */
  onBeforeAsk?: (question: string) => boolean | void;
}

type Entry = { id: number; kind: 'user' | 'assistant' | 'pending' | 'note' | 'error'; text: string };
type Note = { text: string; canFetchMore: boolean };

/**
 * Ask questions about the data the dbx components in the same DbxProvider have loaded. Each
 * component sends what it displays; lists send their first 20 batches, and at least every row they
 * have loaded (fetched through the normal query route), and "Fetch more rows" extends that. The proxy's /chat route never runs a
 * query; requests for other data get a fixed reply. Answers are rendered as plain text.
 */
export function DbxChat({ placeholder = 'Ask about the data on this page', onAnswer, onBeforeAsk, ...common }: DbxChatProps) {
  const client = useDbxClient();
  const snapshots = useDbxSnapshots();
  const collect = useDbxChatData();
  const [status, setStatus] = useState<ReturnType<typeof chatAvailability> | null>(null);
  const [check, setCheck] = useState(0);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [history, setHistory] = useState<ChatTurn[]>([]);
  const [question, setQuestion] = useState('');
  const [pending, setPending] = useState<AbortController | null>(null);
  const [fetching, setFetching] = useState<AbortController | null>(null);
  const [pages, setPages] = useState(CHAT_PAGES);
  const [note, setNote] = useState<Note>({ text: coverageNote(0, []).text, canFetchMore: false });
  const nextId = useRef(0);
  const logRef = useRef<HTMLDivElement>(null);

  // Abort an in-flight question or fetch on unmount, and when the client (endpoint) changes: its
  // answer belongs to the old endpoint and must not enter the log or the history sent to the new one.
  const pendingRef = useRef<AbortController | null>(null);
  pendingRef.current = pending;
  const fetchingRef = useRef<AbortController | null>(null);
  fetchingRef.current = fetching;
  useEffect(
    () => () => {
      pendingRef.current?.abort();
      fetchingRef.current?.abort();
    },
    [client],
  );

  useEffect(() => {
    const controller = new AbortController();
    setStatus((s) => (s?.available ? null : s)); // don't accept questions until the new client is checked
    const hasChat = typeof client.chat === 'function';
    (hasChat ? client.health({ signal: controller.signal }).catch(() => null) : Promise.resolve(null)).then((health: HealthInfo | null) => {
      if (!controller.signal.aborted) setStatus(chatAvailability(health, hasChat));
    });
    return () => controller.abort();
  }, [client, check]);

  useEffect(() => {
    if (status?.available) setNote((n) => ({ ...n, text: coverageNote(snapshots().length, []).text }));
  }, [status, snapshots]);

  useEffect(() => {
    logRef.current?.scrollTo?.({ top: logRef.current.scrollHeight });
  }, [entries]);

  const add = (kind: Entry['kind'], text: string): number => {
    const id = nextId.current++;
    setEntries((e) => [...e, { id, kind, text }]);
    return id;
  };

  /** Fetch the chat data for `n` batches and show what it covers (also warms the lists' caches). */
  const refreshCoverage = useCallback(
    async (n: number) => {
      const controller = new AbortController();
      setFetching(controller);
      try {
        const items = await collect(n, controller.signal);
        if (!controller.signal.aborted) {
          const { widgets, coverage } = chatContext(items, '', history);
          setNote(coverageNote(widgets, coverage));
        }
      } catch {
        // Aborted or failed: keep the previous note.
      } finally {
        setFetching((f) => (f === controller ? null : f));
      }
    },
    [collect, history],
  );

  const fetchMore = () => {
    if (pending || fetching) return;
    const next = pages + CHAT_PAGES;
    setPages(next);
    void refreshCoverage(next);
  };

  const ask = useCallback(
    async (raw: string) => {
      const q = raw.trim();
      if (!q || pending || !status?.available || !client.chat) return;
      if (onBeforeAsk?.(q) === false) return;
      fetchingRef.current?.abort();
      const controller = new AbortController();
      setPending(controller);
      setQuestion('');
      add('user', q);
      const waitId = add('pending', 'Thinking');
      try {
        const { context, coverage, widgets } = chatContext(await collect(pages, controller.signal), q, history);
        setNote(coverageNote(widgets, coverage));
        const res = await client.chat({ question: q, history, context }, { signal: controller.signal });
        setEntries((e) => e.map((x) => (x.id === waitId ? { ...x, kind: 'assistant', text: res.answer } : x)));
        if (!res.refused) setHistory((h) => appendTurns(h, q, res.answer));
        onAnswer?.(q, res);
      } catch (err) {
        const cancelled = controller.signal.aborted || isAbortError(err);
        setEntries((e) => [
          ...e.filter((x) => x.id !== waitId),
          { id: nextId.current++, kind: cancelled ? 'note' : 'error', text: cancelled ? 'Cancelled.' : err instanceof Error ? err.message : String(err) },
        ]);
      } finally {
        setPending(null);
      }
    },
    [client, collect, history, onAnswer, onBeforeAsk, pages, pending, status],
  );

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void ask(question);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void ask(question);
    }
  };

  let body;
  if (!status) body = <div className="dbx-unavailable">Checking chat…</div>;
  else if (!status.available)
    body = (
      <div className="dbx-unavailable" role="status">
        {status.message}{' '}
        {status.retry ? (
          <button type="button" className="dbx-btn" data-action="retry" onClick={() => setCheck((n) => n + 1)}>
            Retry
          </button>
        ) : null}
      </div>
    );
  else
    body = (
      <div className="dbx-chat">
        <div className="dbx-chat-log" role="log" aria-live="polite" aria-label="Conversation" ref={logRef}>
          {entries.map((m) => (
            // Plain text only: answers are model output and are never parsed as HTML.
            <div key={m.id} className={`dbx-msg dbx-${m.kind}${m.kind === 'pending' ? ' dbx-assistant' : ''}`}>
              {m.text}
            </div>
          ))}
        </div>
        <form className="dbx-chat-form" onSubmit={onSubmit}>
          <textarea
            name="question"
            rows={2}
            maxLength={1000}
            aria-label="Question about the data on this page"
            placeholder={placeholder}
            value={question}
            disabled={Boolean(pending)}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={onKeyDown}
            // Warm the tables' chat data while the user types, and show what it covers.
            onFocus={() => {
              if (!pending && !fetching) void refreshCoverage(pages);
            }}
          />
          <div className="dbx-chat-actions">
            <button type="submit" className="dbx-btn dbx-primary" data-action="send" disabled={Boolean(pending)}>
              Ask
            </button>
            {pending ? (
              <button type="button" className="dbx-btn" data-action="cancel" onClick={() => pending.abort()}>
                Cancel
              </button>
            ) : null}
          </div>
        </form>
        <div className="dbx-chat-foot">
          <span className="dbx-chat-note">{note.text}</span>
          <span className="dbx-chat-btns">
            {note.canFetchMore ? (
              <button type="button" className="dbx-btn" data-action="more" disabled={Boolean(pending || fetching)} onClick={fetchMore}>
                {fetching ? 'Fetching…' : 'Fetch more rows'}
              </button>
            ) : null}
            <button
              type="button"
              className="dbx-btn"
              data-action="clear"
              disabled={Boolean(pending)}
              onClick={() => {
                fetching?.abort();
                setEntries([]);
                setHistory([]);
                setPages(CHAT_PAGES);
                setNote({ text: coverageNote(snapshots().length, []).text, canFetchMore: false });
              }}
            >
              Clear
            </button>
          </span>
        </div>
      </div>
    );

  return <Frame {...common}>{body}</Frame>;
}
