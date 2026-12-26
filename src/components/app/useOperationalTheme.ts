import { useEffect, useLayoutEffect, useState } from 'react';
import {
  applyKomaTheme,
  isMatchingThemeChangedEvent,
  isMatchingThemeStorageEvent,
  KOMA_THEME_CHANGED_EVENT,
  nextKomaTheme,
  persistScopedKomaTheme,
  readScopedKomaTheme,
  resolveThemeStorageKey,
  type KomaTheme,
  type KomaThemeScope,
} from '../../config/theme';

/** Owns the operational appearance lifecycle independently of App's operational data. */
export function useOperationalTheme(scope: KomaThemeScope | null, operationalScopeKey: string) {
  const storageKey = resolveThemeStorageKey(scope);
  const [theme, setTheme] = useState<KomaTheme>(() => readScopedKomaTheme(scope));

  // A changed tenant/portal must project its appearance before the next paint.
  useLayoutEffect(() => {
    const next = readScopedKomaTheme(scope);
    applyKomaTheme(next);
    setTheme(next);
  }, [scope, storageKey, operationalScopeKey]);

  useEffect(() => {
    const reconcile = () => {
      const next = readScopedKomaTheme(scope);
      applyKomaTheme(next);
      setTheme(next);
    };
    const handleStorage = (event: StorageEvent) => {
      if (isMatchingThemeStorageEvent(event, storageKey)) reconcile();
    };
    const handleThemeChange = (event: Event) => {
      if (isMatchingThemeChangedEvent(event, storageKey)) reconcile();
    };
    window.addEventListener('storage', handleStorage);
    window.addEventListener(KOMA_THEME_CHANGED_EVENT, handleThemeChange);
    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener(KOMA_THEME_CHANGED_EVENT, handleThemeChange);
    };
  }, [scope, storageKey]);

  const toggleTheme = () => setTheme(persistScopedKomaTheme(scope, nextKomaTheme(theme)));
  return { theme, toggleTheme };
}
