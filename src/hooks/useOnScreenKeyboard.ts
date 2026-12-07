import { useEffect, useState } from 'react';

const KEYBOARD_MIN_PX = 120; // smaller differences are browser bars

/**
 * True while an on-screen keyboard covers part of the page. iOS (and Chrome on
 * Android) lays the keyboard over the page without resizing it, so this also
 * publishes the visible area as CSS variables, used by the app's root and by
 * elements fixed to the bottom:
 *   --app-height       height of the app above the keyboard
 *   --keyboard-inset   how far to lift elements fixed to the bottom
 */
export function useOnScreenKeyboard(): boolean {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const root = document.documentElement;
    const update = () => {
      const covered = window.innerHeight - vv.height;
      const active = document.activeElement;
      const editing = active instanceof HTMLElement && (active.isContentEditable || active.matches('input, textarea'));
      const isOpen = editing && vv.scale < 1.05 && covered > KEYBOARD_MIN_PX; // not a pinch-zoom
      setOpen(isOpen);
      if (isOpen) {
        root.dataset.keyboard = '';
        root.style.setProperty('--app-height', `${vv.height}px`);
        root.style.setProperty('--keyboard-inset', `${covered}px`);
        // iOS scrolls the page to show the cursor; the app already fits above the keyboard.
        if (window.scrollY > 0 || vv.offsetTop > 0) window.scrollTo(0, 0);
      } else {
        delete root.dataset.keyboard;
        root.style.removeProperty('--app-height');
        root.style.removeProperty('--keyboard-inset');
      }
    };
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    document.addEventListener('focusin', update);
    document.addEventListener('focusout', update);
    update();
    return () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
      document.removeEventListener('focusin', update);
      document.removeEventListener('focusout', update);
    };
  }, []);

  return open;
}
