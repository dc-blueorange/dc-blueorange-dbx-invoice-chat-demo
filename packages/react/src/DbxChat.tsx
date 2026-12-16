import {
  appendTurns,
  chatAvailability,
  conversationBytes,
  isAbortError,
  limitSnapshots,
  type ChatResponse,
  type ChatTurn,
  type HealthInfo,
} from '@dbx-widgets/core';
import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useDbxClient, useDbxSnapshots } from './context.js';
import { Frame, type CommonProps } from './frame.js';

export interface DbxChatProps extends CommonProps {
  placeholder?: string;
  /** Called after each answer. */
  onAnswer?: (question: string, response: ChatResponse) => void;
}

type Entry = { id: number; kind: 'user' | 'assistant' | 'pending' | 'note' | 'error'; text: string };

const widgetNote = (n: number) => `Answers use data from ${n} widget${n === 1 ? '' : 's'} on this page.`;

/**
 * Ask questions about the data the dbx components in the same DbxProvider are displaying.
 * Sends their snapshots (never a query) to the proxy's /chat route; requests for other data get a
 * fixed reply. Answers are rendered as plain text.
 */
export function DbxChat({ placeholder = 'Ask about the data on this page', onAnswer, ...common }: DbxChatProps) {
  const client = useDbxClient();
  const snapshots = useDbxSnapshots();
  const [status, setStatus] = useState<ReturnType<typeof chatAvailability> | null>(null);
  const [check, setCheck] = useState(0);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [history, setHistory] = useState<ChatTurn[]>([]);
  const [question, setQuestion] = useState('');
  const [pending, setPending] = useState<AbortController | null>(null);
  const [widgets, setWidgets] = useState(0);
  const nextId = useRef(0);
  const logRef = useRef<HTMLDivElement>(null);

  // Abort an in-flight question on unmount, and when the client (endpoint) changes: its answer
  // belongs to the old endpoint and must not enter the log or the history sent to the new one.
  const pendingRef = useRef<AbortController | null>(null);
  pendingRef.current = pending;
  useEffect(() => () => pendingRef.current?.abort(), [client]);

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
    if (status?.available) setWidgets(snapshots().length);
  }, [status, snapshots]);

  useEffect(() => {
    logRef.current?.scrollTo?.({ top: logRef.current.scrollHeight });
  }, [entries]);

  const add = (kind: Entry['kind'], text: string): number => {
    const id = nextId.current++;
    setEntries((e) => [...e, { id, kind, text }]);
    return id;
  };

  const ask = useCallback(
    async (raw: string) => {
      const q = raw.trim();
      if (!q || pending || !status?.available || !client.chat) return;
      const context = limitSnapshots(snapshots(), conversationBytes(q, history));
      const controller = new AbortController();
      setPending(controller);
      setQuestion('');
      add('user', q);
      const waitId = add('pending', 'Thinking');
      try {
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
        setWidgets(context.length);
      }
    },
    [client, history, onAnswer, pending, snapshots, status],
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
          <span>{widgetNote(widgets)}</span>
          <button
            type="button"
            className="dbx-btn"
            data-action="clear"
            disabled={Boolean(pending)}
            onClick={() => {
              setEntries([]);
              setHistory([]);
            }}
          >
            Clear
          </button>
        </div>
      </div>
    );

  return <Frame {...common}>{body}</Frame>;
}
