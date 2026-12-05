#!/usr/bin/env node
/**
 * CLI oficial de provisionamento expresso KÔMA (Caminho B).
 *
 * Consome POST /api/provisioning/express com dry-run determinístico,
 * chave de idempotência e suporte a texto estruturado ou JSON.
 * Nunca imprime tokens nem senhas no stdout/stderr.
 */

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const APP_URL = "https://app.komafood.com.br";
const DEFAULT_API_URL = "https://sistema-gourmet-bistro-production.up.railway.app";

function parseArgs(argv) {
  const flags = {};
  const positionals = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      positionals.push(arg);
      continue;
    }
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      flags[key] = next;
      i += 1;
    } else {
      flags[key] = true;
    }
  }
  return { flags, positionals };
}

function usage() {
  console.log(
    [
      "Uso oficial: koma-provision (CLI de provisionamento expresso KÔMA)",
      "",
      "Variáveis de ambiente:",
      "  KOMA_AGENT_READ_TOKEN       Token somente leitura (aceito em --dry-run)",
      "  KOMA_PROVISIONING_API_TOKEN Token escopado para criar restaurantes (sem poder de exclusão)",
      "  KOMA_PROVISIONING_TOKEN     Alias legado para KOMA_PROVISIONING_API_TOKEN (ou KOMA_SUPERADMIN_TOKEN)",
      `  KOMA_API_URL                URL do backend (padrão: ${DEFAULT_API_URL})`,
      "",
      "Opções:",
      "  --input <arquivo>         Lê texto estruturado ou JSON com briefing/catálogo (blueprint)",
      "  --stdin                   Lê texto/JSON estruturado da entrada padrão",
      "  --apply                   Executa o briefing mesmo se o arquivo estiver em modo de prévia",
      "  --dry-run                 Valida e pré-visualiza sem criar registros no banco",
      "  --temporary-access        Gera login provisório para o briefing QA",
      "  --credentials-file <path> Guarda senha e link de teste em arquivo privado, reutilizado no retry",
      "  --recover-qa-link          Rotaciona o link privado de uma janela QA ainda válida",
      "  --handoff <id>            Envia convite ao dono. JSON de entrada: owner_name e owner_email",
      "  --qa-lab                  Marca como laboratório QA e abre janela privada de QA",
      "  --restaurant-id <id>      Sugere ID elegível específico (sem forçar histórico)",
      "  --idempotency-key <key>   Chave idempotente explícita para evitar duplicação",
      "  --actor <identificador>   Rótulo de auditoria do executor",
      "  --json                    Saída JSON pura sem textos adicionais",
    ].join("\n"),
  );
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf-8");
}

function privateCredentials(file, scope) {
  const noFollow = fs.constants.O_NOFOLLOW || 0;
  try {
    const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | noFollow, 0o600);
    try {
      const saved = { ...scope, password: randomBytes(32).toString("base64url") };
      fs.writeFileSync(fd, JSON.stringify(saved) + "\n");
      fs.fsyncSync(fd);
      return saved;
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }

  const fd = fs.openSync(file, fs.constants.O_RDONLY | noFollow);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o077) || stat.size > 4096) {
      throw new Error("Use um arquivo de credenciais privado (0600), de sua propriedade.");
    }
    if (process.getuid && stat.uid !== process.getuid()) {
      throw new Error("O arquivo de credenciais pertence a outro usuário.");
    }
    let saved;
    try {
      saved = JSON.parse(fs.readFileSync(fd, "utf8"));
    } catch {
      throw new Error("Arquivo de credenciais inválido.");
    }
    if (!saved || saved.slug !== scope.slug || saved.apiUrl !== scope.apiUrl
        || saved.key !== scope.key || typeof saved.password !== "string" || saved.password.length < 24) {
      throw new Error("O arquivo de credenciais não corresponde a esta execução.");
    }
    return saved;
  } finally {
    fs.closeSync(fd);
  }
}

function savePrivateCredentials(file, credentials) {
  const temporary = file + "." + randomBytes(12).toString("hex") + ".tmp";
  const fd = fs.openSync(temporary, "wx", 0o600);
  try {
    try {
      fs.writeFileSync(fd, JSON.stringify(credentials, null, 2) + "\n");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function canonicalQaLinks(data) {
  const slug = String(data.subdomain || "");
  const menuPath = "/c/" + slug;
  if (!/^[a-z0-9][a-z0-9-]*$/.test(slug) ||
      data.paths?.publicMenu !== menuPath || data.paths?.cashier !== "/?view=caixa") {
    throw new Error("A API não retornou as rotas oficiais do Caixa e do cardápio.");
  }
  const urls = {
    cashier: APP_URL + data.paths.cashier,
    publicMenu: APP_URL + menuPath,
  };
  if (data.qa?.qaMenuPath) {
    const privatePath = new URL(data.qa.qaMenuPath, APP_URL);
    const token = privatePath.searchParams.get("qa_token");
    if (privatePath.origin !== APP_URL || privatePath.pathname !== menuPath ||
        !token || !/^\d+\.[A-Za-z0-9_-]{16,128}$/.test(token) ||
        token.split(".")[0] !== String(data.id)) {
      throw new Error("A API retornou um link privado inválido.");
    }
    // Fragmentos não são enviados ao servidor web nem incluídos no Referer.
    urls.qaMenu = urls.publicMenu + "#qa_token=" + token;
  }
  return urls;
}

async function main() {
  const { flags } = parseArgs(process.argv.slice(2));
  if (flags.help || flags.h) {
    usage();
    process.exit(0);
  }

  let rawContent = "";
  if (typeof flags.input === "string") {
    const resolved = path.resolve(process.cwd(), flags.input);
    rawContent = fs.readFileSync(resolved, "utf-8");
  } else if (flags.stdin) {
    rawContent = await readStdin();
  } else {
    usage();
    process.exit(1);
  }

  const trimmed = rawContent.trim();
  if (!trimmed) {
    console.error("Erro: entrada vazia.");
    process.exit(1);
  }

  let body = {};
  if (trimmed.startsWith("{")) {
    try {
      body = JSON.parse(trimmed);
    } catch {
      console.error("Erro: JSON inválido.");
      process.exit(1);
    }
  } else {
    body = { structured_text: trimmed };
  }

  if (flags["dry-run"] && flags.apply) throw new Error("Escolha --dry-run ou --apply.");
  if (flags["dry-run"]) body.dry_run = true;
  if (flags.apply) body.dry_run = false;
  if (flags["qa-lab"]) body.qa_lab = true;
  if (typeof flags["restaurant-id"] === "string") {
    const parsedId = Number.parseInt(flags["restaurant-id"], 10);
    if (!Number.isInteger(parsedId) || parsedId <= 0) {
      console.error("Erro: --restaurant-id precisa ser inteiro positivo.");
      process.exit(1);
    }
    body.restaurant_id = parsedId;
  }

  const handoff = flags.handoff;
  if (handoff && (body.temporary_access || typeof handoff !== "string" || !/^[1-9][0-9]*$/.test(handoff)
      || body.dry_run || flags["temporary-access"] || flags["qa-lab"])) {
    throw new Error("Use --handoff com um ID válido e envie apenas os dados do proprietário.");
  }
  if (flags["temporary-access"]) {
    body.temporary_access = true;
    body.qa_lab = true;
  }
  if (body.temporary_access && !body.blueprint) {
    throw new Error("O acesso provisório exige o JSON com blueprint completo.");
  }

  const isDryRun = body.dry_run === true;
  const token = String(
    isDryRun
      ? process.env.KOMA_AGENT_READ_TOKEN ||
          process.env.KOMA_PROVISIONING_API_TOKEN ||
          process.env.KOMA_PROVISIONING_TOKEN ||
          process.env.KOMA_SUPERADMIN_TOKEN ||
          ""
      : process.env.KOMA_PROVISIONING_API_TOKEN ||
          process.env.KOMA_PROVISIONING_TOKEN ||
          process.env.KOMA_SUPERADMIN_TOKEN ||
          "",
  ).trim();
  if (!token) {
    console.error(
      isDryRun
        ? "Erro: defina KOMA_AGENT_READ_TOKEN, KOMA_PROVISIONING_API_TOKEN ou KOMA_SUPERADMIN_TOKEN antes de executar."
        : "Erro: defina KOMA_PROVISIONING_API_TOKEN, KOMA_PROVISIONING_TOKEN ou KOMA_SUPERADMIN_TOKEN antes de executar.",
    );
    process.exit(1);
  }

  const apiUrl = String(flags["api-url"] || process.env.KOMA_API_URL || DEFAULT_API_URL)
    .trim()
    .replace(/\/$/, "");
  if (body.temporary_access || handoff) {
    const url = new URL(apiUrl);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
      throw new Error("Use HTTPS para credenciais provisórias e entrega ao proprietário.");
    }
  }
  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
  if (typeof flags["idempotency-key"] === "string" && flags["idempotency-key"].trim()) {
    headers["Idempotency-Key"] = flags["idempotency-key"].trim();
  }
  if (typeof flags.actor === "string" && flags.actor.trim()) {
    headers["X-Provisioning-Actor"] = flags.actor.trim();
  }

  if (flags["recover-qa-link"] && (!body.temporary_access || isDryRun)) {
    throw new Error("Recupere o link reaplicando o briefing original de acesso provisório.");
  }

  let savedCredentials;
  if (body.temporary_access && !isDryRun) {
    const key = headers["Idempotency-Key"] || body.idempotency_key;
    if (typeof flags["credentials-file"] !== "string" || !body.subdomain || !key) {
      throw new Error("Informe o subdomínio, a chave de idempotência e --credentials-file para aplicar.");
    }
    savedCredentials = privateCredentials(flags["credentials-file"], { slug: body.subdomain, key, apiUrl });
    body.admin_password = savedCredentials.password;
    body.recover_qa_link = Boolean(flags["recover-qa-link"] || !savedCredentials.qaMenuUrl);
  }

  const endpoint = handoff ? `/api/provisioning/tenants/${handoff}/owner-handoff` : "/api/provisioning/express";
  const response = await fetch(`${apiUrl}${endpoint}`, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(60_000),
    headers,
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const detail = data?.detail;
    const safeDetail = Array.isArray(detail)
      ? detail.map(({ loc, msg, type }) => ({ loc, msg, type }))
      : typeof detail === "string" ? detail : "Resposta inválida da API KÔMA.";
    console.error(
      JSON.stringify(
        {
          ok: false,
          status: response.status,
          detail: safeDetail,
        },
        null,
        2,
      ),
    );
    process.exit(1);
  }

  if (body.temporary_access && isDryRun && (data.blueprintVersion !== 1 || data.activation?.temporaryAccess !== true)) {
    throw new Error("A API consultada não confirmou o briefing e o acesso provisório. Confira KOMA_API_URL e a revisão do serviço.");
  }

  if (data.dryRun && Array.isArray(data.missingFields) && data.missingFields.length > 0 && !flags.json) {
    console.error(
      `Atenção (dry-run): campos obrigatórios ausentes sem invenção: ${data.missingFields.join(", ")}`,
    );
  }

  // Sanitiza qualquer token acidental antes de imprimir
  const output = { ...data };
  if (output.activation && typeof output.activation === "object") {
    output.activation = {
      mode: output.activation.mode,
      invitePending: output.activation.mode === "invite_pending",
      ...(output.activation.temporaryAccess ? { temporaryAccess: true } : {}),
      ...(output.activation.temporaryAccessExpiresAt
        ? { temporaryAccessExpiresAt: output.activation.temporaryAccessExpiresAt }
        : {}),
      ...(typeof output.activation.inviteQueued === "boolean"
        ? { inviteQueued: output.activation.inviteQueued }
        : {}),
      ...(typeof output.activation.sendOwnerInvite === "boolean"
        ? { sendOwnerInvite: output.activation.sendOwnerInvite }
        : {}),
    };
  }
  if (output.qa && typeof output.qa === "object") {
    output.qa = { active: output.qa.active === true, expiresAt: output.qa.expiresAt };
  }
  if (savedCredentials) {
    const urls = canonicalQaLinks(data);
    const qaMenuUrl = urls.qaMenu || (data.qa?.active ? savedCredentials.qaMenuUrl : undefined);
    if (output.qa) output.qa.hasPrivatePreview = Boolean(qaMenuUrl);
    output.urls = { cashier: urls.cashier, publicMenu: urls.publicMenu };
    output.credentialsFile = path.resolve(flags["credentials-file"]);
    if (data.activation?.temporaryAccessExpiresAt) {
      savePrivateCredentials(output.credentialsFile, {
        ...savedCredentials,
        restaurantId: data.id,
        username: data.admin?.email,
        cashierUrl: urls.cashier,
        publicMenuUrl: urls.publicMenu,
        qaMenuUrl,
        accessExpiresAt: data.activation.temporaryAccessExpiresAt,
        qaExpiresAt: data.qa?.expiresAt,
      });
    } else {
      // Reaplicar depois da entrega não recupera acesso do proprietário.
      const { qaMenuUrl: retiredLink, ...retiredCredentials } = savedCredentials;
      savePrivateCredentials(output.credentialsFile, retiredCredentials);
    }
  }
  console.log(JSON.stringify(output, null, 2));
}

main().catch((error) => {
  console.error("Falha em koma-provision:", error instanceof Error ? error.message : String(error));
  process.exit(1);
});
