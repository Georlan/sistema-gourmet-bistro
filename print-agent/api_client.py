"""
Cliente HTTP para comunicação com a API de impressão do Kôma Bistrô (/api/print-agents).
"""

import logging
from typing import Any, Callable, Dict, Iterable, List, Optional, Set
import requests
from retry_budget import RetryBudget
from remote_commands import PROTOCOL_VERSION, REMOTE_CAPABILITIES

log = logging.getLogger("print-agent.api")
AGENT_CAPABILITIES = ["connect_usb", "test_bluetooth"]
AGENT_VERSION = "2026.12.02.1"


class AgentAuthenticationError(RuntimeError):
    """A credencial persistida foi revogada e precisa de novo pareamento."""


class AckResult(set):
    """IDs confirmados pelo backend + IDs que ele recusou definitivamente.

    ``rejected`` contém trabalhos inexistentes, encerrados ou pertencentes a
    outro agente: reenviar a confirmação nunca terá outro resultado.
    """

    def __init__(self, confirmed: Iterable[str] = (), rejected: Iterable[str] = ()):
        super().__init__(confirmed)
        self.rejected = frozenset(rejected) - frozenset(self)


def _diagnostics_with_capabilities(
    diagnostics: Optional[Dict[str, Any]],
) -> Optional[Dict[str, Any]]:
    if not diagnostics:
        return diagnostics
    return {
        **diagnostics,
        "capabilities": AGENT_CAPABILITIES,
        "agent_version": AGENT_VERSION,
    }


class KomaApiClient:
    def __init__(
        self,
        api_url: str,
        agent_token: str,
        *,
        device_metadata_provider: Optional[Callable[[], Dict[str, Any]]] = None,
    ):
        self.api_url = api_url.rstrip("/")
        self.agent_token = agent_token
        self.registered_agent_id = ""
        self._device_metadata_provider = device_metadata_provider
        # Mantém a conexão HTTP/TLS aberta entre os ciclos de polling. Além de
        # reduzir a latência, evita um novo handshake para cada job consultado.
        self.session = requests.Session()
        self._claim_retry = RetryBudget()
        self._heartbeat_retry = RetryBudget()
        self.headers = {
            "Content-Type": "application/json",
            "X-Agent-Token": agent_token,
            "User-Agent": f"KomaPrintAgent/{AGENT_VERSION}",
        }

    @staticmethod
    def _check_auth(response):
        # Somente 401 prova credencial desconhecida/revogada. 403/409 de uma
        # rota de agente indicam conflito de posse do job ou bloqueio de
        # borda; apagar a credencial nesses casos exigiria novo pareamento
        # sem que o token tivesse sido revogado.
        if response.status_code == 401:
            raise AgentAuthenticationError("A autorização deste computador foi revogada.")

    def register(self, agent_id: str, jwt_token: str) -> Optional[str]:
        """Registra um novo agente na API via JWT de admin e obtém o token permanente do agente."""
        url = f"{self.api_url}/api/print-agents/register"
        headers = {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {jwt_token}",
            "User-Agent": f"KomaPrintAgent/{AGENT_VERSION}",
        }
        try:
            resp = self.session.post(
                url,
                json={"agent_id": agent_id},
                headers=headers,
                timeout=10,
            )
            if resp.status_code == 200:
                data = resp.json()
                token = data.get("agent_token")
                if token:
                    self.agent_token = token
                    self.headers["X-Agent-Token"] = token
                    # O backend pode atribuir um agent_id distinto quando o
                    # solicitado já pertence a outro computador do restaurante.
                    self.registered_agent_id = str(data.get("agent_id") or agent_id)
                    log.info(f"Agente '{self.registered_agent_id}' registrado com sucesso na API!")
                    return token
            log.error(f"Falha ao registrar agente (HTTP {resp.status_code}): {resp.text}")
        except Exception as e:
            log.error(f"Erro ao conectar na API para registrar agente: {e}")
        return None

    def heartbeat(
        self,
        diagnostics: Optional[Dict[str, Any]] = None,
        device_metadata: Optional[Dict[str, Any]] = None,
    ) -> Optional[Dict[str, Any]]:
        """Envia o heartbeat e recebe um eventual comando do painel."""
        if not self.agent_token or not self._heartbeat_retry.ready():
            return None
        url = f"{self.api_url}/api/print-agents/heartbeat"
        body: Dict[str, Any] = (
            {"diagnostics": _diagnostics_with_capabilities(diagnostics)}
            if diagnostics
            else {}
        )
        metadata = device_metadata
        if metadata is None and self._device_metadata_provider is not None:
            try:
                metadata = self._device_metadata_provider()
            except Exception:
                metadata = None
        if isinstance(metadata, dict) and metadata:
            for key in (
                "protocol_version",
                "app_name",
                "app_version",
                "os_family",
                "os_version",
                "device_uid",
                "capabilities",
                "applied_config_rev",
                "applied_config_hash",
            ):
                if key in metadata and metadata[key] is not None:
                    body[key] = metadata[key]
        try:
            resp = self.session.post(
                url,
                json=body,
                headers=self.headers,
                timeout=5,
            )
            self._check_auth(resp)
            if resp.status_code == 200:
                payload = resp.json()
                self._heartbeat_retry.recover()
                return payload if isinstance(payload, dict) else {}
            self._heartbeat_retry.fail(resp)
            return None
        except AgentAuthenticationError:
            raise
        except Exception as e:
            self._heartbeat_retry.fail()
            log.debug(f"Erro ao enviar heartbeat: {e}")
            return None

    def ack_remote_command(self, command_id: str) -> bool:
        """Confirma o recebimento de um comando remoto v2 antes de executá-lo."""
        if not self.agent_token or not command_id:
            return False
        url = f"{self.api_url}/api/print-agents/v2/commands/{command_id}/ack"
        try:
            resp = self.session.post(url, json={}, headers=self.headers, timeout=5)
            self._check_auth(resp)
            # A conflict can mean cancellation or expiry; it is not execution authority.
            return resp.status_code == 200 and resp.json().get("status") in {"running", "ok"}
        except AgentAuthenticationError:
            raise
        except Exception as exc:
            log.debug("Erro ao confirmar ACK do comando v2 '%s': %s", command_id, exc)
            return False

    def complete_remote_command(
        self,
        command_id: str,
        result: Dict[str, Any],
    ) -> bool:
        """Reporta resultado, evidência sanitizada e diagnóstico de um comando remoto v2."""
        if not self.agent_token or not command_id:
            return False
        url = f"{self.api_url}/api/print-agents/v2/commands/{command_id}/complete"
        body: Dict[str, Any] = {
            "success": bool(result.get("success")),
            "result_code": str(result.get("result_code") or result.get("code") or "unknown")[:64],
            "result_message": str(
                result.get("result_message") or result.get("message") or "Comando concluído."
            )[:500],
            "evidence": result.get("evidence") if isinstance(result.get("evidence"), dict) else {},
        }
        if isinstance(result.get("diagnostics"), dict):
            body["diagnostics"] = _diagnostics_with_capabilities(result["diagnostics"])
        try:
            resp = self.session.post(url, json=body, headers=self.headers, timeout=10)
            self._check_auth(resp)
            return resp.status_code == 200
        except AgentAuthenticationError:
            raise
        except Exception as exc:
            log.error("Erro ao concluir comando v2 '%s': %s", command_id, exc)
            return False

    def get_simulator_feed(
        self,
        cursor: Optional[Dict[str, str]] = None,
        limit: int = 10,
    ) -> Optional[Dict[str, Any]]:
        """Observa novos PrintJobs sem reservar nem alterar a fila."""
        if not self.agent_token:
            return None
        safe_limit = max(1, min(int(limit), 20))
        params: Dict[str, Any] = {"limit": safe_limit}
        if cursor and cursor.get("created_at"):
            params["after_created_at"] = cursor["created_at"]
            params["after_id"] = cursor.get("id", "")
        url = f"{self.api_url}/api/print-agents/simulator/agent-feed"
        try:
            resp = self.session.get(
                url,
                params=params,
                headers=self.headers,
                timeout=5,
            )
            self._check_auth(resp)
            if resp.status_code == 200:
                payload = resp.json()
                return payload if isinstance(payload, dict) else None
            if resp.status_code in (404, 405):
                log.debug("Backend ainda não oferece o feed do simulador automático.")
                return None
            log.warning(
                "Falha ao observar fila para simulação (HTTP %s): %s",
                resp.status_code,
                resp.text,
            )
        except AgentAuthenticationError:
            raise
        except Exception as exc:
            log.debug("Feed do simulador automático indisponível: %s", exc)
        return None

    def complete_command(
        self,
        command_id: str,
        result: Dict[str, Any],
    ) -> bool:
        """Confirma o comando USB e atualiza o diagnóstico em uma chamada."""
        if not self.agent_token or not command_id:
            return False
        url = (
            f"{self.api_url}/api/print-agents/actions/"
            f"{command_id}/complete"
        )
        body = {
            "success": bool(result.get("success")),
            "code": str(result.get("code") or "unknown")[:80],
            "message": str(
                result.get("message") or "Comando concluído."
            )[:300],
            "printer_name": result.get("printer_name"),
            "diagnostics": _diagnostics_with_capabilities(
                result.get("diagnostics")
            ),
        }
        try:
            resp = self.session.post(
                url,
                json=body,
                headers=self.headers,
                timeout=10,
            )
            self._check_auth(resp)
            return resp.status_code == 200
        except AgentAuthenticationError:
            raise
        except Exception as exc:
            log.error(
                "Erro ao confirmar comando local '%s': %s",
                command_id,
                exc,
            )
            return False

    def get_next_job(self) -> Optional[Dict[str, Any]]:
        """Consulta o próximo job sem reservá-lo (compatibilidade legada)."""
        if not self.agent_token or not self._claim_retry.ready():
            return None
        url = f"{self.api_url}/api/print-agents/jobs/next"
        try:
            resp = self.session.get(url, headers=self.headers, timeout=5)
            self._check_auth(resp)
            if resp.status_code == 200:
                data = resp.json()
                self._claim_retry.recover()
                return data if data else None
            self._claim_retry.fail(resp)
        except AgentAuthenticationError:
            raise
        except Exception as e:
            self._claim_retry.fail()
            log.debug(f"Erro ao consultar próximo job: {e}")
        return None

    def claim_next_job(self) -> Optional[Dict[str, Any]]:
        """Busca e reserva atomicamente o próximo job em uma única chamada."""
        if not self.agent_token or not self._claim_retry.ready():
            return None
        url = f"{self.api_url}/api/print-agents/jobs/claim-next?explicit_endpoint=true"
        try:
            resp = self.session.post(url, headers=self.headers, timeout=5)
            self._check_auth(resp)
            if resp.status_code == 200:
                data = resp.json()
                self._claim_retry.recover()
                return data if data else None
            if resp.status_code not in (404, 405):
                self._claim_retry.fail(resp)
                log.warning(
                    "Falha ao buscar e reservar próximo job "
                    f"(HTTP {resp.status_code}): {resp.text}"
                )
                return None
        except AgentAuthenticationError:
            raise
        except Exception as e:
            self._claim_retry.fail()
            log.debug(f"Erro ao buscar e reservar próximo job: {e}")
            return None

        # Compatibilidade durante a atualização: o backend antigo ainda usa
        # GET /jobs/next seguido de POST /jobs/{id}/claim.
        next_job = self.get_next_job()
        if not next_job:
            return None
        if self.claim_job(next_job["id"]):
            return next_job
        return None

    def claim_jobs(self, limit: int = 10) -> List[Dict[str, Any]]:
        """
        Reserva um lote curto em uma única chamada.

        Durante a atualização gradual, volta automaticamente ao endpoint
        unitário sem interromper instalações com backend antigo.
        """
        if not self.agent_token or not self._claim_retry.ready():
            return []
        safe_limit = max(1, min(int(limit), 10))
        url = (
            f"{self.api_url}/api/print-agents/jobs/claim-batch"
            f"?limit={safe_limit}&explicit_endpoint=true"
        )
        try:
            resp = self.session.post(
                url,
                headers=self.headers,
                timeout=5,
            )
            self._check_auth(resp)
            if resp.status_code == 200:
                data = resp.json()
                if not isinstance(data, list):
                    self._claim_retry.fail()
                    return []
                self._claim_retry.recover()
                return data
            if resp.status_code not in (404, 405):
                self._claim_retry.fail(resp)
                log.warning(
                    "Falha ao reservar lote de impressão "
                    f"(HTTP {resp.status_code})"
                )
                return []
        except AgentAuthenticationError:
            raise
        except Exception as exc:
            self._claim_retry.fail()
            log.debug(f"Erro ao reservar lote de impressão: {exc}")
            return []

        legacy_job = self.claim_next_job()
        return [legacy_job] if legacy_job else []

    def claim_job(self, job_id: str) -> Optional[Dict[str, Any]]:
        """Reserva atomicamente o job com ID informado."""
        if not self.agent_token:
            return None
        url = f"{self.api_url}/api/print-agents/jobs/{job_id}/claim"
        try:
            resp = self.session.post(url, headers=self.headers, timeout=5)
            self._check_auth(resp)
            if resp.status_code == 200:
                return resp.json()
            elif resp.status_code in (409, 404):
                log.warning(f"Claim do job '{job_id}' recusado (HTTP {resp.status_code}): {resp.text}")
        except AgentAuthenticationError:
            raise
        except Exception as e:
            log.error(f"Erro ao reivindicar job '{job_id}': {e}")
        return None

    def complete_job(self, job_id: str, printer_name: str = "Padrão") -> bool:
        """Confirma a conclusão da impressão do job no backend."""
        if not self.agent_token:
            return False
        url = f"{self.api_url}/api/print-agents/jobs/{job_id}/complete"
        try:
            resp = self.session.post(
                url,
                json={"printer_name": printer_name},
                headers=self.headers,
                timeout=10,
            )
            self._check_auth(resp)
            return resp.status_code == 200
        except AgentAuthenticationError:
            raise
        except Exception as e:
            log.error(f"Erro ao confirmar conclusão do job '{job_id}': {e}")
            return False

    def complete_jobs(
        self,
        jobs: Iterable[Dict[str, str]],
    ) -> Set[str]:
        """
        Confirma várias entregas ao spooler em uma chamada.

        Retorna somente os IDs aceitos pelo backend. Se o endpoint em lote
        ainda não existir, confirma um por um para manter compatibilidade.
        """
        items = [
            {
                "job_id": str(item["job_id"]),
                "printer_name": item.get("printer_name") or "Padrão",
            }
            for item in jobs
        ]
        if not self.agent_token or not items:
            return set()
        url = f"{self.api_url}/api/print-agents/jobs/complete-batch"
        try:
            resp = self.session.post(
                url,
                json={"jobs": items},
                headers=self.headers,
                timeout=10,
            )
            self._check_auth(resp)
            if resp.status_code == 200:
                data = resp.json()
                requested = {item["job_id"] for item in items}
                return AckResult(
                    (
                        str(job_id)
                        for job_id in data.get("confirmed_job_ids", [])
                    ),
                    rejected=(
                        str(job_id)
                        for job_id in data.get("rejected_job_ids", []) or []
                        if str(job_id) in requested
                    ),
                )
            if resp.status_code not in (404, 405):
                log.warning(
                    "Falha ao confirmar lote de impressão "
                    f"(HTTP {resp.status_code}): {resp.text}"
                )
                return set()
        except AgentAuthenticationError:
            raise
        except Exception as exc:
            log.error(f"Erro ao confirmar lote de impressão: {exc}")
            return set()

        confirmed: Set[str] = set()
        for item in items:
            if self.complete_job(
                item["job_id"],
                printer_name=item["printer_name"],
            ):
                confirmed.add(item["job_id"])
        return confirmed

    def release_jobs(self, job_ids: Iterable[str]) -> Set[str]:
        """Devolve ao backend os jobs reservados mas ainda não impressos."""
        unique_ids = list(dict.fromkeys(str(job_id) for job_id in job_ids))
        if not self.agent_token or not unique_ids:
            return set()
        url = f"{self.api_url}/api/print-agents/jobs/release-batch"
        try:
            resp = self.session.post(
                url,
                json={"job_ids": unique_ids[:10]},
                headers=self.headers,
                timeout=5,
            )
            self._check_auth(resp)
            if resp.status_code == 200:
                data = resp.json()
                return {
                    str(job_id)
                    for job_id in data.get("released_job_ids", [])
                }
            log.warning(
                "Falha ao devolver lote não impresso "
                f"(HTTP {resp.status_code}): {resp.text}"
            )
        except AgentAuthenticationError:
            raise
        except Exception as exc:
            log.error(f"Erro ao devolver lote não impresso: {exc}")
        return set()

    def fail_job(self, job_id: str, error_msg: str) -> bool:
        """Notifica o backend sobre falha na impressão do job."""
        if not self.agent_token:
            return False
        url = f"{self.api_url}/api/print-agents/jobs/{job_id}/fail"
        try:
            resp = self.session.post(
                url,
                json={"error": error_msg[:500]},
                headers=self.headers,
                timeout=10,
            )
            self._check_auth(resp)
            return resp.status_code == 200
        except AgentAuthenticationError:
            raise
        except Exception as e:
            log.error(f"Erro ao reportar falha do job '{job_id}': {e}")
            return False
