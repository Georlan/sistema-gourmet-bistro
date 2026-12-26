import React, { useEffect, useState } from "react";
import { LockKeyhole, LogIn, Moon, Sun } from "lucide-react";
import { KOMA_SYMBOL_ON_DARK_SRC, KOMA_SYMBOL_ON_LIGHT_SRC } from "../brand/komaBrand";
import { PasswordRecoveryHelp } from "../components/auth/PasswordRecoveryHelp";
import {
  getSuperAdminToken,
  loginSuperAdmin,
  SUPER_ADMIN_AUTH_REQUIRED_EVENT,
  superAdminErrorMessage,
} from "./superAdminApi";

const SuperAdminPanel = React.lazy(() => import("./SuperAdminPanel"));

const THEME_STORAGE_KEY = "@koma:theme:v2:super-admin";
const LEGACY_THEME_STORAGE_KEY = "koma_superadmin_theme";

function readGateTheme(): "dark" | "light" {
  if (typeof window !== "undefined") {
    try {
      const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
      if (saved === "light" || saved === "dark") return saved;
      const legacy = window.localStorage.getItem(LEGACY_THEME_STORAGE_KEY);
      if (legacy === "light" || legacy === "dark") {
        try {
          window.localStorage.setItem(THEME_STORAGE_KEY, legacy);
        } catch {
          // ignore migration write error
        }
        return legacy;
      }
    } catch {
      // ignore storage errors
    }
  }
  return "dark";
}

export function SuperAdminGate() {
  const [theme, setTheme] = useState<"dark" | "light">(readGateTheme);
  const [isAuthenticated, setIsAuthenticated] = useState(() => Boolean(getSuperAdminToken()));
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.setAttribute("data-koma-theme", theme);
    }
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, theme);
      } catch {
        // ignore storage errors
      }
    }
  }, [theme]);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== THEME_STORAGE_KEY) return;
      if (event.newValue === "light" || event.newValue === "dark") {
        setTheme(event.newValue);
      }
    };
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, []);

  useEffect(() => {
    const requireLogin = () => {
      setIsAuthenticated(false);
      setPassword("");
      setError("Sua sessão terminou. Entre novamente.");
    };
    window.addEventListener(SUPER_ADMIN_AUTH_REQUIRED_EVENT, requireLogin);
    return () => window.removeEventListener(SUPER_ADMIN_AUTH_REQUIRED_EVENT, requireLogin);
  }, []);

  const updateUsername = (value: string) => {
    setUsername(value);
    if (error) setError("");
  };

  const updatePassword = (value: string) => {
    setPassword(value);
    if (error) setError("");
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!username.trim() || !password) return;

    setIsSubmitting(true);
    setError("");
    try {
      await loginSuperAdmin(username.trim(), password);
      setPassword("");
      setIsAuthenticated(true);
    } catch (loginError) {
      setError(superAdminErrorMessage(loginError));
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isAuthenticated) {
    return (
      <React.Suspense
        fallback={
          <main
            className="min-h-screen bg-koma-page text-koma-foreground flex items-center justify-center p-6"
            data-koma-theme={theme}
          >
            <p role="status" className="text-sm text-koma-muted">
              Carregando painel SuperAdmin…
            </p>
          </main>
        }
      >
        <SuperAdminPanel />
      </React.Suspense>
    );
  }

  const brandSrc = theme === "light" ? KOMA_SYMBOL_ON_LIGHT_SRC : KOMA_SYMBOL_ON_DARK_SRC;

  return (
    <main
      className="min-h-screen bg-koma-page text-koma-foreground flex items-center justify-center p-4 sm:p-6 antialiased"
      id="superadmin-login"
      data-testid="superadmin-login"
      data-koma-theme={theme}
      style={{ colorScheme: theme }}
    >
      <section className="w-full max-w-md rounded-2xl border border-koma-border bg-koma-card p-6 shadow-xl sm:p-7">
        <div className="mb-6 flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="grid h-11 w-11 shrink-0 place-items-center rounded-xl border border-koma-border bg-koma-raised">
              <img src={brandSrc} alt="KÔMA" className="h-6 w-6 object-contain" />
            </div>
            <div>
              <h1 className="font-display text-lg font-bold tracking-tight text-koma-foreground">
                Acesso SuperAdmin
              </h1>
              <p className="text-xs text-koma-muted">Sessão restrita da operação KÔMA</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setTheme(current => (current === "dark" ? "light" : "dark"))}
            aria-label={theme === "dark" ? "Ativar modo claro" : "Ativar modo escuro"}
            title={theme === "dark" ? "Modo claro" : "Modo escuro"}
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-koma-border bg-koma-raised text-koma-secondary transition-colors hover:border-koma-border-strong hover:text-koma-foreground"
          >
            {theme === "dark" ? <Sun className="h-4 w-4" aria-hidden="true" /> : <Moon className="h-4 w-4" aria-hidden="true" />}
          </button>
        </div>

        <form className="space-y-4" onSubmit={handleSubmit}>
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-koma-secondary" htmlFor="superadmin-username">
              Usuário
            </label>
            <input
              id="superadmin-username"
              name="username"
              type="text"
              autoComplete="username"
              required
              disabled={isSubmitting}
              value={username}
              onChange={event => updateUsername(event.target.value)}
              className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3.5 py-2 text-sm text-koma-foreground placeholder:text-koma-subtle focus:border-koma-accent focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-koma-secondary" htmlFor="superadmin-password">
              Senha
            </label>
            <input
              id="superadmin-password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              disabled={isSubmitting}
              value={password}
              onChange={event => updatePassword(event.target.value)}
              className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3.5 py-2 text-sm text-koma-foreground placeholder:text-koma-subtle focus:border-koma-accent focus:outline-none"
            />
          </div>

          {error && (
            <p className="rounded-xl border border-koma-danger-border bg-koma-danger-bg px-3.5 py-2.5 text-xs font-medium text-koma-danger-text" role="alert">
              {error}
            </p>
          )}

          <PasswordRecoveryHelp />

          <button
            type="submit"
            disabled={isSubmitting || !username.trim() || !password}
            style={{
              backgroundColor: "var(--koma-action-bg)",
              color: "var(--koma-action-text)",
            }}
            className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold transition-opacity disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isSubmitting ? <LockKeyhole className="h-4 w-4" aria-hidden="true" /> : <LogIn className="h-4 w-4" aria-hidden="true" />}
            {isSubmitting ? "Autenticando..." : "Entrar"}
          </button>
        </form>
      </section>
    </main>
  );
}

export default SuperAdminGate;
