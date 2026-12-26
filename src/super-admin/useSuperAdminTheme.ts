import { useEffect, useState } from "react";

export type SuperAdminTheme = "dark" | "light";

const STORAGE_KEY = "@koma:theme:v2:super-admin";
const LEGACY_STORAGE_KEY = "koma_superadmin_theme";

function readInitialTheme(): SuperAdminTheme {
  if (typeof window === "undefined") return "dark";
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === "light" || saved === "dark") return saved;
    const legacy = window.localStorage.getItem(LEGACY_STORAGE_KEY);
    if (legacy === "light" || legacy === "dark") {
      try {
        window.localStorage.setItem(STORAGE_KEY, legacy);
      } catch {
        // Ignora erro de escrita ao migrar chave legada
      }
      return legacy;
    }
  } catch {
    // Segue com padrão escuro se storage estiver bloqueado
  }
  return "dark";
}

export function useSuperAdminTheme() {
  const [theme, setTheme] = useState<SuperAdminTheme>(readInitialTheme);

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.setAttribute("data-koma-theme", theme);
    }
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(STORAGE_KEY, theme);
      } catch {
        // Ignora erro de storage em navegação privada
      }
    }
  }, [theme]);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY) return;
      if (event.newValue === "light" || event.newValue === "dark") {
        setTheme(event.newValue);
      }
    };
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, []);

  const toggleTheme = () => {
    setTheme(current => (current === "dark" ? "light" : "dark"));
  };

  return { theme, setTheme, toggleTheme };
}
