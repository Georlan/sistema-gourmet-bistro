#!/usr/bin/env python3
"""Generate or check the deterministic KÔMA MCP V2 institutional knowledge index."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
BACKEND_INDEX_PATH = REPO_ROOT / "backend" / "mcp-knowledge-index.json"
GITHUB_REPO = "Georlan/sistema-gourmet-bistro"
GITHUB_BRANCH = "main"

ALL_ROLES = [
    "founder",
    "engineering",
    "support",
    "onboarding",
    "commercial",
    "marketing",
    "automation",
]
OPS_ROLES = ["founder", "engineering", "support", "onboarding", "automation"]
INTERNAL_ROLES = ["founder", "engineering", "support", "automation"]

TOPIC_SPECS: tuple[dict[str, Any], ...] = (
    {
        "topic": "identity_strategy_offer",
        "title": "Identidade, estratégia e oferta do KÔMA",
        "summary": "Posicionamento SaaS multitenant para gastronomia, 5 modelos comerciais de venda e visão universal.",
        "allowed_roles": ALL_ROLES,
        "files": [
            "docs/architecture/GUIA_VIVO_EVOLUCAO_KOMA_B0_B13.md",
            "product-contract.json",
        ],
    },
    {
        "topic": "commercial_contract_capabilities",
        "title": "Contrato comercial e capacidades do produto",
        "summary": "Capacidades ativas, módulos futuros bloqueados, planos e termos do product-contract.json.",
        "allowed_roles": ALL_ROLES,
        "files": [
            "product-contract.json",
            "docs/engineering/commercial-v2a-tracker.md",
            "docs/architecture/product_intent_protection.md",
        ],
    },
    {
        "topic": "guia_vivo_blocks",
        "title": "Guia Vivo B0–B13 e blocos atuais",
        "summary": "Matriz oficial dos 14 blocos (B0–B13) com 3 dimensões: Escopo Original, Ampliado e Homologação.",
        "allowed_roles": ALL_ROLES,
        "files": [
            "docs/architecture/GUIA_VIVO_EVOLUCAO_KOMA_B0_B13.md",
            "docs/legal/b14-conformidade.md",
        ],
    },
    {
        "topic": "scale_up_tracker",
        "title": "Scale Up Tracker e frentes operacionais",
        "summary": "Acompanhamento de confiabilidade, B14, links de suporte, escala e diagnóstico arquitetural.",
        "allowed_roles": OPS_ROLES,
        "files": [
            "docs/operations/scale-up-tracker.md",
            "docs/operations/scale-up-architecture-and-cto-diagnosis.md",
        ],
    },
    {
        "topic": "operations_onboarding_guides",
        "title": "Guias de operação e implantação (Fast Track)",
        "summary": "Padrão obrigatório de onboarding rápido no celular, preparo vs trial e rotina de agentes.",
        "allowed_roles": OPS_ROLES,
        "files": [
            "docs/operations/agent-operations-guide.md",
            "docs/operations/onboarding/fast-track.md",
            "docs/operations/onboarding/README.md",
        ],
    },
    {
        "topic": "support_rules",
        "title": "Regras de suporte, playbooks e resposta a incidentes",
        "summary": "Protocolos de atendimento N1, investigação guiada, links contextuais /ir/ e hotfix de emergência.",
        "allowed_roles": OPS_ROLES,
        "files": [
            "docs/operations/hotfix-emergency-playbook.md",
            "docs/operations/support/first-level-support-playbook.md",
            "docs/operations/support/ai-investigation-protocol.md",
            "docs/operations/first-client-incident-response.md",
        ],
    },
    {
        "topic": "payment_architecture_flows",
        "title": "Arquitetura de pagamentos (consumidor vs SaaS Asaas)",
        "summary": "Separação estrita entre Pix/pagamentos do restaurante ao consumidor e assinatura SaaS KÔMA via Asaas.",
        "allowed_roles": OPS_ROLES,
        "files": [
            "docs/architecture/direct-pix-online-payments.md",
            "docs/architecture/online-payment-gate.md",
            "docs/architecture/saas_pix_automatic_checkout.md",
            "docs/engineering/saas-asaas-migration.md",
        ],
    },
    {
        "topic": "central_360_docs",
        "title": "Documentação da Central 360° e frota de dispositivos",
        "summary": "Controles administrativos do fundador/suporte, auditoria de ações e matriz de dispositivos gerenciados.",
        "allowed_roles": OPS_ROLES,
        "files": [
            "docs/operations/super-admin-owner-controls.md",
            "docs/engineering/remote-device-management-matrix.md",
        ],
    },
    {
        "topic": "security_production_constraints",
        "title": "Restrições de segurança, produção, FinOps e confiabilidade",
        "summary": "Proteção ao tenant ID 6, transações READ ONLY, zero PII, frugalidade Hobby US$ 5 e OAuth V2.",
        "allowed_roles": INTERNAL_ROLES,
        "files": [
            "AGENTS.md",
            "docs/engineering/change-governance.md",
            "docs/engineering/infra-frugal-capacity.md",
            "integrations/mcp-oauth/SESSION_RELIABILITY.md",
        ],
    },
    {
        "topic": "decisions_registry",
        "title": "Decisões arquiteturais vigentes vs substituídas",
        "summary": "Registro explícito de decisões ativas e decisões substituídas para evitar regressões históricas.",
        "allowed_roles": ALL_ROLES,
        "files": [
            "docs/engineering/saas-asaas-migration.md",
            "docs/engineering/frontend-railway-retirement.md",
            "integrations/mcp-oauth/SESSION_RELIABILITY.md",
        ],
    },
    {
        "topic": "official_skills",
        "title": "Skills oficiais do KÔMA e localização das versões",
        "summary": "Catálogo de skills oficiais no repositório e triggers de suporte, engenharia, UX, cloud e Postgres.",
        "allowed_roles": OPS_ROLES,
        "files": [
            ".agents/skills/koma-fast-support/SKILL.md",
        ],
    },
)

DECISIONS_REGISTRY: dict[str, list[dict[str, str]]] = {
    "active": [
        {
            "id": "DEC-BILLING-ASAAS-V5",
            "domain": "saas_billing",
            "decision": "Asaas (e manual_pix como contingência autorizada) é o provedor canônico de assinatura SaaS da plataforma KÔMA.",
            "source_path": "docs/engineering/saas-asaas-migration.md",
        },
        {
            "id": "DEC-FRONTEND-CLOUDFLARE-PAGES",
            "domain": "infra_finops",
            "decision": "Frontend React estático é hospedado exclusivamente no Cloudflare Pages; Railway roda apenas /backend FastAPI.",
            "source_path": "docs/engineering/frontend-railway-retirement.md",
        },
        {
            "id": "DEC-MCP-OAUTH-DO-V2",
            "domain": "mcp_continuity",
            "decision": "OAuth V2 em Durable Objects + SQLite adota inatividade deslizante de 7 dias e validade absoluta de 30 dias, com multi-operador RBAC.",
            "source_path": "integrations/mcp-oauth/SESSION_RELIABILITY.md",
        },
        {
            "id": "DEC-MCP-READONLY-NO-PII",
            "domain": "mcp_security",
            "decision": "Endpoint /mcp é estritamente READ ONLY (SET LOCAL TRANSACTION READ ONLY), sem PII e com exclusão automática de tenants protegidos (ID 6) em agregações.",
            "source_path": "AGENTS.md",
        },
        {
            "id": "DEC-ONBOARDING-FAST-TRACK",
            "domain": "onboarding",
            "decision": "Padrão obrigatório é primeiro acesso + cardápio configurável no celular durante preparação, sem exigir billing/CNPJ na preparação.",
            "source_path": "docs/operations/onboarding/fast-track.md",
        },
    ],
    "superseded": [
        {
            "id": "SUP-SAAS-MERCADO-PAGO",
            "domain": "saas_billing",
            "superseded_decision": "Uso de Mercado Pago para assinatura SaaS do restaurante à plataforma KÔMA.",
            "replaced_by": "DEC-BILLING-ASAAS-V5",
            "note": "Mercado Pago permanece válido apenas como opção de pagamento dos consumidores finais para a loja.",
        },
        {
            "id": "SUP-FRONTEND-RAILWAY-NODE",
            "domain": "infra_finops",
            "superseded_decision": "Serviço Node dedicado para frontend no Railway.",
            "replaced_by": "DEC-FRONTEND-CLOUDFLARE-PAGES",
            "note": "Substituído pelo deploy estático gratuito no Cloudflare Pages.",
        },
        {
            "id": "SUP-MCP-FIXED-3600S-KV",
            "domain": "mcp_continuity",
            "superseded_decision": "Worker stateless com KV TTL fixo de 3600s e cliente/operador único.",
            "replaced_by": "DEC-MCP-OAUTH-DO-V2",
            "note": "Expiração fixa em 1h forçava reconexões frequentes; migrando via cutover controlado para Durable Objects SQLite.",
        },
    ],
}


def _github_url(rel_path: str) -> str:
    return f"https://github.com/{GITHUB_REPO}/blob/{GITHUB_BRANCH}/{rel_path}"


def _clean_text(raw: str) -> str:
    text = re.sub(r"\r\n?", "\n", raw).strip()
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text


def _chunk_markdown(topic: str, rel_path: str, text: str, sha256: str, allowed_roles: list[str]) -> list[dict[str, Any]]:
    lines = text.splitlines()
    chunks: list[dict[str, Any]] = []
    heading = Path(rel_path).name
    buf: list[str] = []

    def _flush() -> None:
        body = _clean_text("\n".join(buf))
        if not body:
            return
        excerpt = body[:1100]
        if len(body) > 1100:
            excerpt = excerpt.rstrip() + " [...]"
        idx = len(chunks) + 1
        chunks.append(
            {
                "id": f"{topic}:{Path(rel_path).stem}:{idx}",
                "topic": topic,
                "title": heading,
                "source_path": rel_path,
                "github_url": _github_url(rel_path),
                "sha256": sha256[:16],
                "allowed_roles": allowed_roles,
                "excerpt": excerpt,
            }
        )

    for line in lines:
        if line.startswith(("# ", "## ", "### ")):
            if buf:
                _flush()
                buf = []
            heading = line.lstrip("#").strip()[:140] or heading
        else:
            buf.append(line)
    if buf:
        _flush()
    return chunks[:12]


def _chunk_json_contract(topic: str, rel_path: str, raw: str, sha256: str, allowed_roles: list[str]) -> list[dict[str, Any]]:
    data = json.loads(raw)
    chunks: list[dict[str, Any]] = []
    for section_key in ("version", "capabilities", "future_modules", "pricing", "limits"):
        if section_key not in data:
            continue
        rendered = json.dumps({section_key: data[section_key]}, ensure_ascii=False, indent=2)
        chunks.append(
            {
                "id": f"{topic}:contract:{section_key}",
                "topic": topic,
                "title": f"product-contract.json -> {section_key}",
                "source_path": rel_path,
                "github_url": _github_url(rel_path),
                "sha256": sha256[:16],
                "allowed_roles": allowed_roles,
                "excerpt": rendered[:1100],
            }
        )
    if not chunks:
        chunks.append(
            {
                "id": f"{topic}:contract:summary",
                "topic": topic,
                "title": "product-contract.json",
                "source_path": rel_path,
                "github_url": _github_url(rel_path),
                "sha256": sha256[:16],
                "allowed_roles": allowed_roles,
                "excerpt": json.dumps(data, ensure_ascii=False, indent=2)[:1100],
            }
        )
    return chunks


def _discover_skills(repo_root: Path) -> list[dict[str, Any]]:
    skills: list[dict[str, Any]] = []
    repo_skills_dir = repo_root / ".agents" / "skills"
    if repo_skills_dir.is_dir():
        for skill_md in sorted(repo_skills_dir.glob("*/SKILL.md")):
            rel = str(skill_md.relative_to(repo_root))
            raw = skill_md.read_bytes()
            sha = hashlib.sha256(raw).hexdigest()[:16]
            text = raw.decode("utf-8", errors="replace")
            first_desc = ""
            for line in text.splitlines():
                if line.lower().startswith("description:"):
                    first_desc = line.split(":", 1)[1].strip()
                    break
            skills.append(
                {
                    "name": skill_md.parent.name,
                    "scope": "repository",
                    "path": rel,
                    "github_url": _github_url(rel),
                    "sha256": sha,
                    "description": first_desc or "Skill oficial versionada no repositório.",
                }
            )
    # Canonical KÔMA workstation skills documented by name without exposing local OS paths
    for name, role_focus in (
        ("fullstack-engineering", "Fluxos ponta-a-ponta UI/API/Banco preserving contratos"),
        ("frontend-ux-engineering", "React/CSS/acessibilidade mobile-first"),
        ("backend-api-engineering", "FastAPI/Pydantic/idempotência/pagamentos"),
        ("postgres-multitenancy", "SQL/RLS/índices/migrações isoladas por tenant"),
        ("debugging-root-cause", "Investigação causal e regressão mínima"),
        ("cicd-production-safety", "GitHub Actions/releases/rollback seguro"),
        ("observability-engineering", "Logs estruturados/OpenTelemetry/PostHog"),
        ("security-review", "Auditoria auth/RBAC/PII/segredos/dependências"),
        ("koma-cloud", "Railway/Cloudflare Pages/Supabase/FinOps"),
        ("koma-support", "Diagnóstico N1 de operação e implantação"),
    ):
        if not any(s["name"] == name for s in skills):
            skills.append(
                {
                    "name": name,
                    "scope": "global_standard",
                    "path": f"~/.gemini/config/skills/{name}/SKILL.md",
                    "github_url": None,
                    "sha256": None,
                    "description": role_focus,
                }
            )
    return skills


def build_knowledge_index(repo_root: Path = REPO_ROOT) -> dict[str, Any]:
    file_digests: dict[str, dict[str, Any]] = {}
    topics_out: list[dict[str, Any]] = []
    chunks_out: list[dict[str, Any]] = []

    for spec in TOPIC_SPECS:
        topic_id = spec["topic"]
        allowed_roles = list(spec["allowed_roles"])
        topic_chunk_count = 0
        resolved_files: list[str] = []

        for rel_path in spec["files"]:
            full_path = repo_root / rel_path
            if not full_path.is_file():
                continue
            resolved_files.append(rel_path)
            raw_bytes = full_path.read_bytes()
            sha = hashlib.sha256(raw_bytes).hexdigest()
            raw_text = raw_bytes.decode("utf-8", errors="replace")

            if rel_path.endswith(".json"):
                file_chunks = _chunk_json_contract(topic_id, rel_path, raw_text, sha, allowed_roles)
            else:
                file_chunks = _chunk_markdown(topic_id, rel_path, raw_text, sha, allowed_roles)

            chunks_out.extend(file_chunks)
            topic_chunk_count += len(file_chunks)
            file_digests[rel_path] = {
                "path": rel_path,
                "sha256": sha[:16],
                "bytes": len(raw_bytes),
                "github_url": _github_url(rel_path),
            }

        if topic_id == "decisions_registry":
            rendered_dec = json.dumps(DECISIONS_REGISTRY, ensure_ascii=False, indent=2)
            chunks_out.append(
                {
                    "id": "decisions_registry:canonical:1",
                    "topic": topic_id,
                    "title": "Decisões vigentes e substituídas",
                    "source_path": "docs/engineering/saas-asaas-migration.md",
                    "github_url": _github_url("docs/engineering/saas-asaas-migration.md"),
                    "sha256": hashlib.sha256(rendered_dec.encode("utf-8")).hexdigest()[:16],
                    "allowed_roles": allowed_roles,
                    "excerpt": rendered_dec[:1100],
                }
            )
            topic_chunk_count += 1

        topics_out.append(
            {
                "topic": topic_id,
                "title": spec["title"],
                "summary": spec["summary"],
                "allowed_roles": allowed_roles,
                "source_files": resolved_files,
                "chunk_count": topic_chunk_count,
            }
        )

    skills = _discover_skills(repo_root)
    return {
        "version": "2026-12-mcp-v2",
        "repo": GITHUB_REPO,
        "branch": GITHUB_BRANCH,
        "topics": topics_out,
        "source_files": [file_digests[k] for k in sorted(file_digests)],
        "decisions_registry": DECISIONS_REGISTRY,
        "official_skills": skills,
        "chunks": chunks_out,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Sync KÔMA MCP institutional knowledge index.")
    parser.add_argument("--check", action="store_true", help="Verify backend/mcp-knowledge-index.json is up to date.")
    args = parser.parse_args(argv)

    rendered = json.dumps(build_knowledge_index(), ensure_ascii=False, indent=2) + "\n"
    if args.check:
        if not BACKEND_INDEX_PATH.is_file():
            sys.stderr.write(f"Missing knowledge index file: {BACKEND_INDEX_PATH}\n")
            return 1
        current = BACKEND_INDEX_PATH.read_text(encoding="utf-8")
        if current != rendered:
            sys.stderr.write("backend/mcp-knowledge-index.json is out of sync; run python3 backend/scripts/sync_mcp_knowledge_index.py\n")
            return 1
        return 0

    BACKEND_INDEX_PATH.write_text(rendered, encoding="utf-8")
    print(f"Wrote {BACKEND_INDEX_PATH} ({len(rendered)} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
