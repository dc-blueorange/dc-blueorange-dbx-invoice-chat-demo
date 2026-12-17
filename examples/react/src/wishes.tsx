import type { ChatResponse } from '@dbx-widgets/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { confettiSplash } from '../../html/confetti.js';

/** Wishes a purchase adds, and how many a new visitor starts with. */
const PACK = 3;
const KEY = 'dbx-demo-wishes';

function load(): number {
  try {
    const saved = Number.parseInt(localStorage.getItem(KEY) ?? '', 10);
    if (Number.isInteger(saved) && saved >= 0) return saved;
  } catch {
    // storage blocked: start with a full pack
  }
  return PACK;
}

/**
 * A local demo of metered chat use: each answered question uses a wish (`spend`, from `onAnswer`);
 * a failed, cancelled or refused one doesn't. With none left, `canAsk()` returns false (the chat
 * holds the question back) and opens the "out of wishes" pop-up; buying adds three more. Kept in this
 * browser only, and no real payment happens: a demo, not metering. Anyone can reset it, so real
 * limits would have to be counted and enforced per user on the proxy's /chat route.
 */
export function useWishes() {
  const [wishes, setWishes] = useState(load);
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    try {
      localStorage.setItem(KEY, String(wishes));
    } catch {
      // storage blocked: the count still works for this visit
    }
  }, [wishes]);
  // Read through a ref so the callback stays stable and sees the latest count.
  const current = useRef(wishes);
  current.current = wishes;
  const canAsk = useCallback((): boolean => {
    if (current.current > 0) return true;
    setAsking(true);
    return false;
  }, []);
  const spend = useCallback((_question: string, response: ChatResponse) => {
    if (response.refused) return; // only the fixed refusal reply: no answer was given
    current.current = Math.max(0, current.current - 1);
    setWishes(current.current);
  }, []);
  const buy = useCallback(() => {
    current.current += PACK;
    setWishes(current.current);
    setAsking(false);
  }, []);
  const dismiss = useCallback(() => setAsking(false), []);
  return { wishes, canAsk, spend, asking, buy, dismiss };
}

export function WishMeter({ wishes }: { wishes: number }) {
  const stars = useRef<HTMLSpanElement>(null);
  const before = useRef(wishes);
  useEffect(() => {
    // Only buying adds wishes: celebrate it (not the first render, nor a spent wish).
    if (wishes > before.current) confettiSplash(stars.current);
    before.current = wishes;
  }, [wishes]);
  return (
    <div className={`wishes${wishes === 0 ? ' none' : ''}`} role="status" aria-live="polite">
      <span>{wishes === 0 ? 'No wishes left' : `${wishes} wish${wishes === 1 ? '' : 'es'} left`}</span>
      <span ref={stars} className="stars" aria-hidden="true">
        {'★'.repeat(Math.min(wishes, 12))}
      </span>
    </div>
  );
}

export function OutOfWishes({ open, onBuy, onDismiss }: { open: boolean; onBuy: () => void; onDismiss: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    else if (!open && d.open) d.close();
  }, [open]);
  const backToQuestion = () => document.querySelector<HTMLTextAreaElement>('.dbx-chat-form textarea')?.focus();
  return (
    <dialog
      ref={ref}
      className="wish-dialog"
      aria-labelledby="out-of-wishes-title"
      onClose={() => {
        onDismiss();
        backToQuestion();
      }}
    >
      <h2 id="out-of-wishes-title">You're out of wishes</h2>
      <p>Each question uses one wish. Would you like to buy more? You get three more wishes, so you can ask three more questions.</p>
      <div className="actions">
        <button type="button" onClick={onDismiss}>
          Not now
        </button>
        <button type="button" className="primary" data-action="buy-wishes" onClick={onBuy}>
          Buy more wishes
        </button>
      </div>
    </dialog>
  );
}
