import type { KeyboardEvent } from 'react';

/** Move selection and focus together within one horizontal tablist. */
export function handleTabNavigation(event: KeyboardEvent<HTMLElement>) {
  const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]:enabled'));
  const current = tabs.indexOf(event.target as HTMLButtonElement);
  if (current === -1) return;
  let next: number;
  switch (event.key) {
    case 'Home': next = 0; break;
    case 'End': next = tabs.length - 1; break;
    case 'ArrowRight': next = (current + 1) % tabs.length; break;
    case 'ArrowLeft': next = (current + tabs.length - 1) % tabs.length; break;
    default: return;
  }
  event.preventDefault();
  tabs[next].focus();
  tabs[next].click();
}
