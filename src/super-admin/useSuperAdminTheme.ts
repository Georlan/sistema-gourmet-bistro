import { useEffect, useState } from "react";

export type SuperAdminTheme = "dark" | "light";

const STORAGE_KEY = "koma_superadmin_theme";

function readInitialTheme(): SuperAdminTheme {
  if (typeof window === "undefined") return "dark";
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // Segue com padrão escuro se storage estiver bloqueado
  }
  if (typeof document !== "undefined") {
    const attr = document.documentElement.getAttribute("data-koma-theme");
    return attr === "light" ? "light" : "dark";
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

  const toggleTheme = () => {
    setTheme(current => (current === "dark" ? "light" : "dark"));
  };

  return { theme, setTheme, toggleTheme };
}
