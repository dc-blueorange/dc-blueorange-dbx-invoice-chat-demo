// A small confetti splash for the demo pages (no dependencies): pieces burst out of an element,
// arc and fall, then are removed; the element itself gets a short pop. Used by the customer page
// (HTML and React) when "Buy more wishes" adds three more. Does nothing for visitors who prefer
// reduced motion, or in browsers without the Web Animations API.

const COLORS = ['var(--yellow)', 'var(--plum)', 'var(--royal)', '#3fbf62', '#f07167'];
const PIECES = 70;
const DURATION = 1400; // ms, the longest a piece stays on screen

/** Burst confetti out of the middle of `from`, and pop it. */
export function confettiSplash(from) {
  if (!from || typeof from.animate !== 'function') return;
  if (globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

  from.animate(
    [{ transform: 'scale(1)' }, { transform: 'scale(1.35)' }, { transform: 'scale(1)' }],
    { duration: 450, easing: 'ease-out' },
  );

  const box = from.getBoundingClientRect();
  const x = box.left + box.width / 2;
  const y = box.top + box.height / 2;
  const layer = document.createElement('div');
  layer.setAttribute('aria-hidden', 'true');
  layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;overflow:hidden;z-index:2147483647';

  for (let i = 0; i < PIECES; i += 1) {
    const piece = document.createElement('span');
    const size = 6 + Math.random() * 6;
    piece.style.cssText =
      `position:absolute;left:${x}px;top:${y}px;width:${size}px;height:${size * (Math.random() < 0.5 ? 0.45 : 1)}px;` +
      `background:${COLORS[i % COLORS.length]};border-radius:${Math.random() < 0.3 ? '50%' : '1px'};`;
    layer.append(piece);

    // Mostly upward, spread over a wide fan; then gravity pulls each piece down past where it started.
    const angle = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.1;
    const speed = 120 + Math.random() * 220;
    const dx = Math.cos(angle) * speed;
    const dy = Math.sin(angle) * speed;
    const spin = (Math.random() - 0.5) * 1080;
    const duration = DURATION * (0.7 + Math.random() * 0.3);
    piece.animate(
      [
        { transform: 'translate(-50%, -50%) rotate(0deg)', opacity: 1 },
        { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) rotate(${spin / 2}deg)`, opacity: 1, offset: 0.45 },
        { transform: `translate(calc(-50% + ${dx * 1.4}px), calc(-50% + ${dy + 260}px)) rotate(${spin}deg)`, opacity: 0 },
      ],
      { duration, easing: 'cubic-bezier(0.2, 0.6, 0.4, 1)', fill: 'forwards' },
    );
  }

  document.body.append(layer);
  setTimeout(() => layer.remove(), DURATION + 100);
}
