import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";

const themeInit = readFileSync("public/theme-init.js", "utf8");

function makeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.sig`;
}

function resolvePwaEntry(
  hostname: string,
  pathname = "/",
  search = "",
  hash = "",
  options?: {
    localStorage?: Record<string, string>;
    sessionStorage?: Record<string, string>;
  },
) {
  const location = { hostname, pathname, search, hash };
  const manifest = { href: "/manifest-operational.webmanifest" };
  let replacedTo: string | null = null;
  let theme: string | null = null;

  const localStore = options?.localStorage ?? { "@koma:theme": "light" };
  const sessionStore = options?.sessionStorage ?? {};

  const mockedWindow = {
    location,
    atob: (input: string) => Buffer.from(input, "base64").toString("binary"),
    history: {
      state: null,
      replaceState: (_state: unknown, _title: string, url: string) => {
        replacedTo = url;
        location.pathname = url;
      },
    },
    localStorage: {
      getItem: (key: string) => (Object.prototype.hasOwnProperty.call(localStore, key) ? localStore[key] : null),
    },
    sessionStorage: {
      getItem: (key: string) => (Object.prototype.hasOwnProperty.call(sessionStore, key) ? sessionStore[key] : null),
    },
  };
  const mockedDocument = {
    getElementById: (id: string) => (id === "koma-manifest" ? manifest : null),
    documentElement: {
      setAttribute: (name: string, value: string) => {
        if (name === "data-koma-theme") theme = value;
      },
    },
  };

  runInNewContext(themeInit, {
    window: mockedWindow,
    document: mockedDocument,
    URLSearchParams,
  });

  return { pathname: location.pathname, manifest: manifest.href, replacedTo, theme };
}

test("domínio operacional pré-login ignora @koma:theme legado e inicia em dark neutro", () => {
  assert.deepEqual(resolvePwaEntry("app.komafood.com.br"), {
    pathname: "/",
    manifest: "/manifest-operational.webmanifest",
    replacedTo: null,
    theme: "dark",
  });
});

test("domínio operacional autenticado restaura o tema v2 do tenant e portal ativos", () => {
  const futureMs = Date.now() + 3600_000;
  const result = resolvePwaEntry("app.komafood.com.br", "/", "", "", {
    localStorage: {
      "@koma:theme": "dark",
      "@koma:theme:v2:caixa:6": "light",
      "@koma:theme:v2:caixa:7": "dark",
    },
    sessionStorage: {
      koma_active_operational_portal: "caixa",
      koma_caixa_token: "tok-6",
      koma_operator_session_caixa: JSON.stringify({
        token: "tok-6",
        expiresAt: futureMs,
        user: { id: "u-1", nome: "Ana", role: "admin", restaurante_id: 6 },
      }),
    },
  });

  assert.deepEqual(result, {
    pathname: "/",
    manifest: "/manifest-operational.webmanifest",
    replacedTo: null,
    theme: "light",
  });
});

test("modo suporte usa @koma:theme:v2:super-admin e não lê o tema do cliente", () => {
  const futureMs = Date.now() + 3600_000;
  const result = resolvePwaEntry("app.komafood.com.br", "/", "?view=caixa&support=1", "", {
    localStorage: {
      "@koma:theme:v2:caixa:6": "light",
      "@koma:theme:v2:super-admin": "dark",
    },
    sessionStorage: {
      koma_support_session: JSON.stringify({ restaurante_id: 6 }),
      koma_active_operational_portal: "caixa",
      koma_caixa_token: "tok-6",
      koma_operator_session_caixa: JSON.stringify({
        token: "tok-6",
        expiresAt: futureMs,
        user: { id: "support:1", nome: "Suporte", role: "admin", restaurante_id: 6 },
      }),
    },
  });

  assert.equal(result.theme, "dark");
});

test("rotas /entregador, /smartpos e /super-admin resolvem seus escopos v2 isolados", () => {
  const futureExp = Math.floor(Date.now() / 1000) + 3600;
  const futureMs = Date.now() + 3600_000;

  const courier = resolvePwaEntry("app.komafood.com.br", "/entregador", "", "", {
    localStorage: {
      "@koma:theme:v2:entregador:8": "light",
      "@koma:theme:v2:caixa:8": "dark",
    },
    sessionStorage: {
      koma_entregador_session_token: makeJwt({ restaurante_id: 8, exp: futureExp }),
    },
  });
  assert.equal(courier.theme, "light");

  const smartPos = resolvePwaEntry("app.komafood.com.br", "/smartpos", "", "", {
    localStorage: { "@koma:theme:v2:smartpos:11": "light" },
    sessionStorage: {
      koma_smartpos_session: JSON.stringify({
        token: "sp-11",
        expiresAt: futureMs,
        user: { id: "sp-1", nome: "POS", role: "caixa", restaurante_id: 11 },
      }),
    },
  });
  assert.equal(smartPos.theme, "light");

  const superAdmin = resolvePwaEntry("app.komafood.com.br", "/super-admin", "", "", {
    localStorage: { "@koma:theme:v2:super-admin": "light" },
  });
  assert.equal(superAdmin.theme, "light");
});

test("atalhos PWA antigos com /cardapio sem restaurante abrem o login operacional em tema neutro", () => {
  for (const path of ["/cardapio", "/cardapio/"]) {
    assert.deepEqual(resolvePwaEntry("app.komafood.com.br", path), {
      pathname: "/",
      manifest: "/manifest-operational.webmanifest",
      replacedTo: "/",
      theme: "dark",
    });
  }
});

test("links explícitos de cardápio no domínio app não são redirecionados", () => {
  for (const [path, query, hash] of [
    ["/cardapio", "?restaurante_id=6", ""],
    ["/cardapio", "?slug=restaurante-a", ""],
    ["/cardapio", "", "#koma-order=pedido-123"],
    ["/c/restaurante-a", "", ""],
  ]) {
    const result = resolvePwaEntry("app.komafood.com.br", path, query, hash);
    assert.equal(result.pathname, path);
    assert.equal(result.manifest, "/manifest.webmanifest");
    assert.equal(result.replacedTo, null);
    assert.equal(result.theme, "dark");
  }
});

test("domínio público do restaurante mantém manifesto e identidade de cardápio", () => {
  assert.deepEqual(resolvePwaEntry("restaurante-a.komafood.com.br"), {
    pathname: "/",
    manifest: "/manifest.webmanifest",
    replacedTo: null,
    theme: "dark",
  });
});

test("endereços IP literais não são tratados como subdomínio de cardápio público", () => {
  for (const host of ["127.0.0.1", "192.168.1.25", "[::1]"]) {
    assert.deepEqual(resolvePwaEntry(host), {
      pathname: "/",
      manifest: "/manifest-operational.webmanifest",
      replacedTo: null,
      theme: "dark",
    });
  }
});

test("rotas comerciais e de cadastro autônomo fixam tema neutro dark", () => {
  for (const path of ["/comecar", "/planos", "/legal", "/contratar", "/aceitar-contrato"]) {
    const result = resolvePwaEntry("app.komafood.com.br", path, "", "", {
      localStorage: {
        "@koma:theme": "light",
        "@koma:theme:v2:super-admin": "light",
      },
    });
    assert.equal(result.theme, "dark");
  }
});

test("manifesto operacional abre na raiz, sem alterar dados de tenant na URL", () => {
  const operational = JSON.parse(readFileSync("public/manifest-operational.webmanifest", "utf8")) as {
    id: string;
    start_url: string;
    scope: string;
  };
  assert.equal(operational.id, "/");
  assert.equal(operational.start_url, "/");
  assert.equal(operational.scope, "/");
});
