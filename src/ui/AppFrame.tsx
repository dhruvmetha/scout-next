import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useEffectEvent, useRef, type ReactNode } from 'react';
import { useOverlayPortal } from './AnchoredMenu';
import { IconButton } from './IconButton';
import styles from './AppFrame.module.css';

type AppFrameProps = {
  header: ReactNode;
  children: ReactNode;
  drawer: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

type Swipe = {
  start: Touch;
  direction: 1 | -1;
  width: number;
  samples: { time: number; x: number }[];
};

const fields = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';
const controls = `${fields}, button, a[href], summary, [role="slider"], [role="button"]`;

export function AppFrame({ header, children, drawer, open, onOpenChange }: AppFrameProps) {
  const { container, attach } = useOverlayPortal();
  const panelRef = useRef<HTMLElement>(null);
  const scrimRef = useRef<HTMLDivElement>(null);
  const hovered = useRef(false);
  const isOpen = useEffectEvent(() => open);
  const changeOpen = useEffectEvent(onOpenChange);
  const hasDrawer = Boolean(drawer);

  useEffect(() => {
    if (!open) hovered.current = false;
  }, [open]);

  useEffect(() => {
    const mountedPanel = panelRef.current;
    if (!container || !mountedPanel || !hasDrawer) return;
    const panel = mountedPanel;
    const doc = panel.ownerDocument;
    const fine = window.matchMedia('(hover: hover) and (pointer: fine)');
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    const listeners = new AbortController();
    const { signal } = listeners;
    const capture = { capture: true, signal };
    const touch = { ...capture, passive: false };
    let dwell: number | undefined;
    let intent: 'open' | 'close' | undefined;
    let swipe: Swipe | undefined;
    let animation: Animation | undefined;

    function canOpen() {
      return !isOpen() && doc.visibilityState === 'visible' && !doc.activeElement?.matches(fields)
        && ![...doc.querySelectorAll('dialog[open], [role="dialog"], [role="menu"], [popover]:popover-open')].some(
          (element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility === 'visible',
        );
    }

    function clearDwell() {
      window.clearTimeout(dwell);
      intent = undefined;
    }

    function move(event: PointerEvent) {
      if (!fine.matches || event.pointerType !== 'mouse' || event.buttons || swipe || animation) {
        clearDwell();
        return;
      }
      let next: typeof intent;
      if (isOpen()) {
        if (hovered.current && event.clientX > panel.getBoundingClientRect().right) next = 'close';
      } else if (event.clientX >= 0 && event.clientX <= 6 && event.clientY >= 0
        && event.clientY < window.innerHeight && canOpen()) {
        next = 'open';
      }
      if (next === intent) return;
      clearDwell();
      if (!next) return;
      intent = next;
      dwell = window.setTimeout(() => {
        intent = undefined;
        if (next === 'open' && canOpen()) {
          hovered.current = true;
          changeOpen(true);
        } else if (next === 'close' && isOpen() && hovered.current) {
          changeOpen(false);
        }
      }, next === 'open' ? 200 : 300);
    }

    function pin() {
      hovered.current = false;
      clearDwell();
    }

    function clearAnimation() {
      animation?.cancel();
      animation = undefined;
      delete panel.dataset.swiping;
    }

    function settle(commit: boolean) {
      const current = swipe;
      swipe = undefined;
      if (!current?.width) return;
      const opening = current.direction === 1;
      const next = commit ? opening : !opening;
      if (commit) {
        pin();
        changeOpen(next);
      }
      if (!animation) return;
      const css = getComputedStyle(panel);
      const from = css.transform;
      const easing = css.getPropertyValue('--easing-standard');
      const duration = Number.parseFloat(css.getPropertyValue('--duration-sheet'));
      animation.cancel();
      animation = panel.animate([{ transform: from }, { transform: next ? 'none' : 'translateX(-100%)' }], {
        duration,
        easing,
        fill: 'both',
      });
      animation.onfinish = clearAnimation;
    }

    function touchStart(event: TouchEvent) {
      clearDwell();
      if (swipe) settle(false);
      if (animation?.playState === 'finished') clearAnimation();
      const start = event.changedTouches[0];
      if (!start || event.touches.length !== 1 || animation || !(start.target instanceof Element)
        || ('touchType' in start && start.touchType === 'stylus')) return;
      const closing = isOpen();
      const target = start.target;
      // The outer strip belongs to the browser or system Back gesture.
      if (closing ? !panel.contains(target) && !scrimRef.current?.contains(target)
        : start.clientX < 24 || start.clientX > 48 || !canOpen()) return;
      for (let element: Element | null = target; element && element !== doc.body && element !== panel
        && element !== scrimRef.current; element = element.parentElement) {
        const css = getComputedStyle(element);
        if (element.matches(controls) || !/^(auto|manipulation)$/.test(css.touchAction)
          || (/(auto|scroll)/.test(css.overflowX) && element.scrollWidth > element.clientWidth + 1)) return;
      }
      swipe = { start, direction: closing ? -1 : 1, width: 0, samples: [{ time: event.timeStamp, x: start.clientX }] };
    }

    function touchMove(event: TouchEvent) {
      if (!swipe) return;
      const point = event.touches[0];
      if (event.touches.length !== 1 || point?.identifier !== swipe.start.identifier) {
        settle(false);
        return;
      }
      const dx = point.clientX - swipe.start.clientX;
      const dy = point.clientY - swipe.start.clientY;
      if (!swipe.width) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 3) return;
        if (Math.abs(dy) >= Math.abs(dx) || swipe.direction * dx <= 0 || !event.cancelable) {
          swipe = undefined;
          return;
        }
        event.preventDefault();
        if (Math.abs(dx) < 10) return;
        if (swipe.direction === 1 ? !canOpen() : !isOpen()) {
          swipe = undefined;
          return;
        }
        swipe.width = panel.getBoundingClientRect().width;
        if (!reduced.matches) {
          panel.dataset.swiping = '';
          animation = panel.animate([{ transform: 'translateX(-100%)' }, { transform: 'none' }], {
            duration: swipe.width, fill: 'both',
          });
          animation.pause();
        }
      }
      if (event.cancelable) event.preventDefault();
      swipe.samples.push({ time: event.timeStamp, x: point.clientX });
      while (swipe.samples[1] && swipe.samples[1].time <= event.timeStamp - 100) swipe.samples.shift();
      if (animation) {
        const visible = (swipe.direction === 1 ? 0 : swipe.width) + dx;
        animation.currentTime = Math.max(0, Math.min(swipe.width, visible));
      }
    }

    function lift(event: TouchEvent) {
      const current = swipe;
      if (!current) return;
      const point = [...event.changedTouches].find((item) => item.identifier === current.start.identifier);
      if (!point) return;
      if (current.width && event.cancelable) event.preventDefault();
      const reference = current.samples.findLast(({ time }) => time <= event.timeStamp - 100) ?? current.samples[0];
      const elapsed = reference ? event.timeStamp - reference.time : 0;
      const speed = reference && elapsed > 0 ? current.direction * (point.clientX - reference.x) / elapsed : 0;
      const distance = current.direction * (point.clientX - current.start.clientX);
      settle(event.type === 'touchend' && (speed >= 0.4 || (speed > -0.4 && distance >= current.width / 3)));
    }

    function cancel() {
      clearDwell();
      settle(false);
    }

    doc.addEventListener('pointermove', move, capture);
    doc.addEventListener('pointerdown', clearDwell, capture);
    doc.addEventListener('pointerup', move, capture);
    doc.addEventListener('pointercancel', clearDwell, capture);
    doc.documentElement.addEventListener('pointerleave', (event) => {
      if (isOpen()) move(event);
      else clearDwell();
    }, { signal });
    panel.addEventListener('click', pin, { signal });
    fine.addEventListener('change', clearDwell, { signal });
    doc.addEventListener('touchstart', touchStart, { ...capture, passive: true });
    doc.addEventListener('touchmove', touchMove, touch);
    doc.addEventListener('touchend', lift, touch);
    doc.addEventListener('touchcancel', lift, touch);
    doc.addEventListener('visibilitychange', cancel, { signal });
    for (const event of ['blur', 'popstate', 'hashchange']) window.addEventListener(event, cancel, { signal });
    return () => {
      listeners.abort();
      clearDwell();
      clearAnimation();
    };
  }, [container, hasDrawer]);

  const links = <><Dialog.Title className={styles.title} aria-hidden="true">Scout</Dialog.Title>{drawer}</>;

  return (
    <Dialog.Root open={open && hasDrawer} onOpenChange={onOpenChange}>
      <div inert={open && hasDrawer}>
        <header className={styles.bar}>
          {hasDrawer && (
            <Dialog.Trigger asChild ref={attach}>
              <IconButton label="Menu" icon="☰" />
            </Dialog.Trigger>
          )}
          <div className={styles.headerContent}>{header}</div>
        </header>
        {children}
      </div>
      {container && hasDrawer && (
        <Dialog.Portal container={container} forceMount>
          {open && <Dialog.Overlay ref={scrimRef} className={styles.scrim} />}
          <aside className={styles.panel} ref={panelRef} data-open={open}>
            {open ? (
              <Dialog.Content aria-label="Menu" aria-labelledby={undefined} aria-modal="true" className={styles.content}
                onOpenAutoFocus={(event) => {
                  if (!(event.target instanceof HTMLElement)) return;
                  const firstLink = event.target.querySelector<HTMLElement>('a[href]');
                  if (!firstLink) return;
                  event.preventDefault();
                  firstLink.focus({ preventScroll: true });
                }}>
                {links}
              </Dialog.Content>
            ) : (
              <div aria-hidden="true" inert className={styles.content}>{links}</div>
            )}
          </aside>
        </Dialog.Portal>
      )}
    </Dialog.Root>
  );
}
