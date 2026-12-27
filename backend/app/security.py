import asyncio
import jwt
from datetime import datetime, timedelta, timezone
from types import MappingProxyType
from typing import Any, Union, Optional
import bcrypt
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import OAuth2PasswordBearer
from sqlalchemy import and_
from sqlalchemy.orm import Session
from .config import settings
from .database import _effective_tenant_id, get_db
from .models import Restaurante, Usuario
from .session_models import UserSessionVersion
from .support_models import SupportOperatorUser, SupportSession

# Password context configuration
def verify_password(plain_password: str, hashed_password: str) -> bool:
    """Verifies a plain text password against its bcrypt hash."""
    try:
        return bcrypt.checkpw(
            plain_password.encode("utf-8"), 
            hashed_password.encode("utf-8")
        )
    except Exception:
        return False

def get_password_hash(password: str) -> str:
    """Generates a bcrypt hash from a plain text password."""
    salt = bcrypt.gensalt()
    hashed = bcrypt.hashpw(password.encode("utf-8"), salt)
    return hashed.decode("utf-8")

RESERVED_CLAIMS = {"sub", "exp", "restaurante_id", "role", "tv", "sa_gen"}


def superadmin_session_generation() -> str:
    """Opaque generation changes with credentials or an explicit revocation.

    Never place the password hash itself in a readable JWT payload.
    """
    import hashlib
    import hmac
    import json
    import os
    material = json.dumps([os.getenv("SUPERADMIN_USERNAME", ""),
                           os.getenv("SUPERADMIN_PASSWORD_HASH", ""),
                           os.getenv("SUPERADMIN_SESSION_VERSION", "1")])
    return hmac.new(settings.SECRET_KEY.encode(), material.encode(), hashlib.sha256).hexdigest()

# Matriz central de autorização do backoffice. As rotas devem depender de uma
# permissão de negócio, em vez de repetir listas de cargos localmente.
PERMISSION_ROLES = MappingProxyType({
    "caixa:operar": frozenset({"admin", "gerente", "caixa"}),
    "smartpos:receber": frozenset({"garcom", "caixa", "gerente"}),
    "pedidos:criar_rapido": frozenset({"admin", "gerente", "caixa", "garcom", "atendente"}),
    "pedidos:consultar_cliente": frozenset({"admin", "gerente", "caixa", "atendente"}),
    "clientes:operar": frozenset({"admin", "gerente", "caixa", "atendente"}),
    "equipe:administrar": frozenset({"admin", "gerente", "caixa"}),
    "estoque:consultar": frozenset({"admin", "gerente", "caixa"}),
    "estoque:administrar": frozenset({"admin", "gerente", "caixa"}),
    # A consulta operacional inclui caixa. A extração em massa exige gestão.
    "financeiro:exportar_pix": frozenset({"admin", "gerente"}),
    "financeiro:consultar_pix": frozenset({"admin", "gerente", "caixa"}),
    "financeiro:confirmar_pix": frozenset({"admin", "gerente", "caixa"}),
    "financeiro:estornar_pix": frozenset({"admin", "gerente", "caixa"}),
    "financeiro:referencia_pix": frozenset({"admin", "gerente"}),
    "financeiro:consultar": frozenset({"admin", "gerente", "caixa"}),
    "financeiro:administrar": frozenset({"admin", "gerente", "caixa"}),
    "relatorios:consultar": frozenset({"admin", "gerente", "caixa"}),
    "relatorios:administrar": frozenset({"admin", "gerente", "caixa"}),
    "catalogo:administrar": frozenset({"admin", "gerente", "caixa"}),
    "configuracoes:administrar": frozenset({"admin", "gerente", "caixa"}),
    "fidelidade:operar": frozenset({"admin", "gerente", "caixa"}),
    "fidelidade:administrar": frozenset({"admin", "gerente", "caixa"}),
    "privacidade:administrar": frozenset({"admin", "gerente", "caixa"}),
    "impressao:administrar": frozenset({"admin", "gerente", "caixa"}),
    "comandas:forcar_fechamento": frozenset({"admin", "gerente", "caixa"}),
    "comandas:reabrir": frozenset({"admin", "gerente", "caixa"}),
    "pedidos:alterar_status": frozenset({"admin", "gerente", "caixa", "cozinha"}),
    # Dispatch, courier assignment and fulfillment are not kitchen operations.
    "pedidos:operar_logistica": frozenset({"admin", "gerente", "caixa"}),
    "pedidos:alterar_modalidade": frozenset({"admin", "gerente", "caixa"}),
})


def get_user_token_version(db: Session, *, user_id: str, restaurante_id: int) -> int:
    """Retorna a geração atual dos JWTs do usuário; ausência de linha equivale a 1."""
    version = (
        db.query(UserSessionVersion.token_version)
        .filter(
            UserSessionVersion.user_id == str(user_id),
            UserSessionVersion.restaurante_id == restaurante_id,
        )
        .scalar()
    )
    return int(version or 1)


def revoke_user_sessions(db: Session, *, user_id: str, restaurante_id: int) -> int:
    """Invalida todos os JWTs operacionais já emitidos para um usuário.

    O lock da identidade serializa inclusive a primeira revogação, quando ainda
    não existe linha em ``user_session_versions``. O caller controla o commit
    para manter revogação e ação administrativa na mesma transação.
    """
    locked_user = (
        db.query(Usuario.id)
        .filter(
            Usuario.id == str(user_id),
            Usuario.restaurante_id == restaurante_id,
        )
        .with_for_update()
        .first()
    )
    if locked_user is None:
        raise ValueError("Usuário não encontrado no restaurante informado.")

    session_version = (
        db.query(UserSessionVersion)
        .filter(
            UserSessionVersion.user_id == str(user_id),
            UserSessionVersion.restaurante_id == restaurante_id,
        )
        .with_for_update()
        .first()
    )
    if session_version is None:
        session_version = UserSessionVersion(
            user_id=str(user_id),
            restaurante_id=restaurante_id,
            token_version=2,
        )
        db.add(session_version)
    else:
        session_version.token_version = int(session_version.token_version or 1) + 1

    db.flush()
    db.info.setdefault("revoked_websocket_sessions", set()).add((restaurante_id, str(user_id)))
    return int(session_version.token_version)


def qa_staff_access_remaining(user: Usuario) -> timedelta | None:
    expires_at = getattr(user, "qa_access_expires_at", None)
    if expires_at is None:
        return None
    return expires_at.replace(tzinfo=expires_at.tzinfo or timezone.utc) - datetime.now(timezone.utc)


def create_access_token(
    subject: Union[str, Any],
    restaurante_id: int,
    expires_delta: Optional[timedelta] = None,
    role: Optional[str] = None,
    extra_claims: Optional[dict] = None,
    token_version: Optional[int] = None,
) -> str:
    """Creates a JWT access token for persistent login session."""
    if extra_claims:
        conflicts = RESERVED_CLAIMS.intersection(extra_claims.keys())
        if conflicts:
            raise ValueError(f"extra_claims não pode conter chaves reservadas: {', '.join(sorted(conflicts))}")

    if restaurante_id is None or not isinstance(restaurante_id, int) or isinstance(restaurante_id, bool):
        raise ValueError("restaurante_id é obrigatório e deve ser um inteiro válido.")

    if restaurante_id < 0 or (restaurante_id == 0 and role != "superadmin"):
        raise ValueError("restaurante_id deve ser um inteiro positivo válido.")

    if subject is None or str(subject).strip() == "":
        raise ValueError("subject é obrigatório.")

    if token_version is not None and (
        not isinstance(token_version, int)
        or isinstance(token_version, bool)
        or token_version <= 0
    ):
        raise ValueError("token_version deve ser um inteiro positivo válido.")

    if role == "superadmin":
        admin_ttl = timedelta(minutes=settings.SUPERADMIN_TOKEN_EXPIRE_MINUTES)
        expires_delta = min(expires_delta, admin_ttl) if expires_delta else admin_ttl
    if expires_delta:
        expire = datetime.now(timezone.utc) + expires_delta
    else:
        expire = datetime.now(timezone.utc) + timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES)
    
    to_encode = {}
    if extra_claims:
        to_encode.update(extra_claims)

    to_encode["sub"] = str(subject)
    to_encode["exp"] = expire
    to_encode["restaurante_id"] = restaurante_id
    if role is not None:
        to_encode["role"] = role
    if role == "superadmin":
        to_encode["sa_gen"] = superadmin_session_generation()
    if token_version is not None:
        to_encode["tv"] = token_version

    encoded_jwt = jwt.encode(to_encode, settings.SECRET_KEY, algorithm=settings.ALGORITHM)
    return encoded_jwt



oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/auth/login", auto_error=False)


def _authenticated_user_from_token(
    token: str,
    db: Session,
    *,
    release_transaction: bool = True,
) -> Usuario:
    """Valida assinatura, tenant, geração de sessão e estado atual da conta.

    O JWT seleciona o escopo RLS da requisição, mas nunca é a fonte final de
    cargo, status ou geração de sessão. Esses atributos são sempre recarregados
    do banco. Tokens legados sem ``tv`` continuam válidos somente enquanto o
    usuário nunca tiver passado por uma revogação (geração persistida = 1).
    Depois da validação, a entidade é destacada e a transação somente-leitura é
    encerrada para devolver a conexão ao pool antes da execução da rota.
    """
    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Credenciais inválidas ou ausentes.",
        headers={"WWW-Authenticate": "Bearer"},
    )
    try:
        payload = jwt.decode(
            token,
            settings.SECRET_KEY,
            algorithms=[settings.ALGORITHM],
        )
        user_id = payload.get("sub")
        restaurante_id = payload.get("restaurante_id")
        token_version = payload.get("tv")
        if (
            user_id is None
            or not isinstance(restaurante_id, int)
            or isinstance(restaurante_id, bool)
            or restaurante_id <= 0
        ):
            raise credentials_exception
        if token_version is not None and (
            not isinstance(token_version, int)
            or isinstance(token_version, bool)
            or token_version <= 0
        ):
            raise credentials_exception
    except jwt.PyJWTError:
        raise credentials_exception

    # Suporte Administrativo KÔMA (Support Mode auditado)
    if bool(payload.get("support_mode")):
        support_session_id = payload.get("support_session_id")
        token_jti = payload.get("jti")
        if not support_session_id or not token_jti:
            raise credentials_exception

        session_rec = (
            db.query(SupportSession)
            .filter(
                SupportSession.id == str(support_session_id),
                SupportSession.restaurante_id == restaurante_id,
                SupportSession.token_jti == str(token_jti),
            )
            .first()
        )
        if session_rec is None or session_rec.status != "active":
            if db.in_transaction():
                db.rollback()
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Sessão de suporte encerrada ou inexistente. Faça login novamente.",
                headers={"WWW-Authenticate": "Bearer"},
            )

        now_utc = datetime.now(timezone.utc)
        expires_at = session_rec.expires_at
        if expires_at.tzinfo is None:
            expires_at = expires_at.replace(tzinfo=timezone.utc)
        if now_utc > expires_at:
            session_rec.status = "expired"
            try:
                db.commit()
            except Exception:
                if db.in_transaction():
                    db.rollback()
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Sessão de suporte expirada. Solicite novo acesso administrativo.",
                headers={"WWW-Authenticate": "Bearer"},
            )

        if db.in_transaction():
            db.rollback()

        return SupportOperatorUser(
            operator=str(session_rec.operator),
            restaurante_id=int(restaurante_id),
            session_id=str(session_rec.id),
            reason=str(session_rec.reason or ""),
        )

    row = (
        db.query(Usuario, UserSessionVersion.token_version, Restaurante.saas_status)
        .outerjoin(
            UserSessionVersion,
            and_(
                UserSessionVersion.user_id == Usuario.id,
                UserSessionVersion.restaurante_id == restaurante_id,
            ),
        )
        .outerjoin(
            Restaurante,
            Restaurante.id == Usuario.restaurante_id,
        )
        .filter(Usuario.id == str(user_id))
        .first()
    )
    if row is None:
        if db.in_transaction():
            db.rollback()
        raise credentials_exception

    user, stored_token_version, tenant_saas_status = row
    if user.restaurante_id != restaurante_id:
        if db.in_transaction():
            db.rollback()
        raise credentials_exception

    current_token_version = int(stored_token_version or 1)
    if (
        (token_version is None and current_token_version != 1)
        or (token_version is not None and token_version != current_token_version)
    ):
        if db.in_transaction():
            db.rollback()
        raise credentials_exception

    status_val = str(
        getattr(user, "status", "pendente_ativacao") or "pendente_ativacao"
    ).lower().strip()
    if status_val != "ativo":
        if db.in_transaction():
            db.rollback()
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Conta de usuário pendente, inativa ou bloqueada.",
        )

    qa_remaining = qa_staff_access_remaining(user)
    if qa_remaining is not None and qa_remaining <= timedelta():
        if db.in_transaction():
            db.rollback()
        raise credentials_exception

    # Check SaaS tenant status
    if restaurante_id and restaurante_id > 0 and tenant_saas_status == "suspended":
        if db.in_transaction():
            db.rollback()
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Restaurante temporariamente suspenso na plataforma KÔMA.",
        )

    # O restante da requisição só precisa dos campos já carregados do usuário.
    # Em rotas síncronas cujo tenant já está vinculado na sessão e no contexto,
    # preservar a transação aberta evita um segundo checkout no QueuePool e uma
    # segunda chamada a set_config() na execução imediata da rota.
    db.expunge(user)
    keep_open = not release_transaction and _effective_tenant_id(db) == restaurante_id
    if not keep_open and db.in_transaction():
        db.rollback()
    return user

def _should_release_auth_transaction(request: Request | None) -> bool:
    if request is None:
        return True
    endpoint = request.scope.get("endpoint") if hasattr(request, "scope") else None
    return endpoint is None or asyncio.iscoroutinefunction(endpoint)


def get_current_garcom_optional(
    request: Request,
    token: Optional[str] = Depends(oauth2_scheme),
    db: Session = Depends(get_db),
) -> Optional[Usuario]:
    """
    Optional dependency. Returns the authenticated operator when a token exists.

    Support tokens remain read-only here too because several legacy operational
    routes use this optional dependency for both reads and writes.
    """
    if not token:
        return None
    current_user = _authenticated_user_from_token(
        token, db, release_transaction=_should_release_auth_transaction(request),
    )
    _enforce_support_read_only(request, current_user)
    return current_user


def _required_authenticated_user(
    token: Optional[str],
    db: Session,
    *,
    release_transaction: bool = True,
) -> Usuario:
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Credenciais inválidas ou ausentes.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return _authenticated_user_from_token(
        token, db, release_transaction=release_transaction,
    )


def get_current_user(
    request: Request,
    token: Optional[str] = Depends(oauth2_scheme),
    db: Session = Depends(get_db),
) -> Usuario:
    """Autentica a sessão operacional e mantém Modo Suporte read-only.

    O bloqueio fica neste ponto comum para cobrir inclusive rotas legadas que
    dependem diretamente de get_current_user em vez dos factories de permissão.
    A única mutação própria do suporte usa uma dependência separada e explícita.
    """
    current_user = _required_authenticated_user(
        token, db, release_transaction=_should_release_auth_transaction(request),
    )
    _enforce_support_read_only(request, current_user)
    return current_user


def get_current_user_for_support_action(
    token: Optional[str] = Depends(oauth2_scheme),
    db: Session = Depends(get_db),
) -> Usuario:
    """Autenticação estreita para ações que pertencem ao próprio Modo Suporte.

    Hoje é usada para encerrar a própria sessão. Não deve proteger mutações do
    tenant nem substituir get_current_user em rotas operacionais.
    """
    return _required_authenticated_user(token, db)


def ensure_permission(current_user: Optional[Usuario], permission: str) -> Usuario:
    """Valida uma permissão da matriz central para uso dentro de uma rota."""
    if permission not in PERMISSION_ROLES:
        raise RuntimeError(f"Permissão desconhecida na matriz RBAC: {permission}")

    if current_user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Credenciais inválidas ou ausentes.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    status_val = str(
        getattr(current_user, "status", "pendente_ativacao") or "pendente_ativacao"
    ).lower().strip()
    if status_val != "ativo":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Conta de usuário pendente, inativa ou bloqueada."
        )

    if getattr(current_user, "qa_access_expires_at", None) is not None and permission in {
        "equipe:administrar", "financeiro:administrar", "privacidade:administrar",
        "financeiro:exportar_pix", "financeiro:referencia_pix",
    }:
        raise HTTPException(403, "Permissão reservada ao proprietário definitivo.")

    if permission in {"financeiro:exportar_pix", "financeiro:referencia_pix"} and getattr(current_user, "is_support_mode", False):
        raise HTTPException(403, "O suporte não permite exportar ou revelar referências de recebimentos.")

    user_role = (current_user.role or current_user.cargo or "garcom").lower().strip()
    if user_role in ("admin", "superadmin"):
        return current_user

    if user_role not in PERMISSION_ROLES[permission]:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=(
                f"Acesso negado: o cargo '{user_role}' não possui a permissão "
                f"'{permission}'."
            )
        )
    return current_user


def _enforce_support_read_only(request: Request, current_user: Usuario) -> None:
    """Impede que a sessão de suporte altere estado do tenant.

    Ferramentas internas que precisam de uma ação explícita de suporte não usam
    estes factories genéricos e continuam exigindo suas próprias dependências.
    """
    if (
        bool(getattr(current_user, "is_support_mode", False))
        and request.method.upper() not in {"GET", "HEAD", "OPTIONS"}
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=(
                "Modo Suporte é somente para diagnóstico. "
                "Alterações administrativas devem ser executadas pelo Super Admin."
            ),
        )


def require_permission(permission: str):
    """Dependency factory baseada na matriz central de permissões."""
    if permission not in PERMISSION_ROLES:
        raise RuntimeError(f"Permissão desconhecida na matriz RBAC: {permission}")

    def permission_checker(
        current_user: Usuario = Depends(get_current_user),
    ) -> Usuario:
        return ensure_permission(current_user, permission)

    return permission_checker


def require_entitled_permission(
    permission: str,
    entitlement: str,
    *,
    detail: str = "Recurso não disponível no plano atual.",
):
    """Exige simultaneamente RBAC do operador e capability efetiva do tenant.

    A permissão responde quem pode operar o recurso. O entitlement responde se
    o restaurante contratou/recebeu a capability. O backend continua sendo a
    autoridade para plano + override explícito de RestauranteCapability.
    """
    if permission not in PERMISSION_ROLES:
        raise RuntimeError(f"Permissão desconhecida na matriz RBAC: {permission}")

    def entitled_permission_checker(
        current_user: Usuario = Depends(get_current_user),
        db: Session = Depends(get_db),
    ) -> Usuario:
        authorized = ensure_permission(current_user, permission)
        from .services.plan_entitlements import require_plan_entitlement
        require_plan_entitlement(
            db,
            int(authorized.restaurante_id),
            entitlement,
            detail=detail,
        )
        return authorized

    return entitled_permission_checker


def require_roles(*allowed_roles: str):
    """
    Dependency factory que verifica se o usuário autenticado é ativo e possui
    um dos cargos autorizados. Admin/superadmin sempre têm acesso total.
    """
    def role_checker(
        current_user: Usuario = Depends(get_current_user),
    ) -> Usuario:
        user_role = (current_user.role or current_user.cargo or "garcom").lower().strip()
        allowed = [r.lower().strip() for r in allowed_roles]

        # Admin e superadmin possuem bypass automático para todas as verificações de autorização
        if user_role in ("admin", "superadmin") or "admin" in allowed:
            if user_role in ("admin", "superadmin"):
                return current_user

        if user_role not in allowed:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Acesso negado: o cargo '{user_role}' não possui permissão para esta operação."
            )
        return current_user

    return role_checker


def require_active_subscription(
    current_user: Usuario = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Dependency que valida o direito de acesso e faturamento (entitlement) do tenant.
    Permite acesso se a assinatura estiver ativa, em período de teste ou dentro do período de graça.
    Se o acesso não for permitido, lança HTTP 402 Payment Required.
    """
    from .services.billing_service import resolve_tenant_entitlement

    user_role = (current_user.role or current_user.cargo or "").lower().strip()
    if user_role == "superadmin":
        return current_user

    entitlement = resolve_tenant_entitlement(db, current_user.restaurante_id)
    if not entitlement.allowed:
        raise HTTPException(
            status_code=status.HTTP_402_PAYMENT_REQUIRED,
            detail={
                "message": "Assinatura do restaurante requer regularização financeira.",
                "reason": entitlement.reason,
                "billing_status": entitlement.billing_status,
            },
        )
    return current_user


def create_motoboy_token(motoboy_id: int, restaurante_id: int, jti: str, *, expires_at: Optional[datetime] = None) -> str:
    """Cria um token JWT temporário seguro para o PWA do Motoboy com TTL de 4 horas e JTI de controle."""
    expire = expires_at if expires_at is not None else datetime.now(timezone.utc) + timedelta(hours=4)
    to_encode = {
        "sub": f"motoboy_{motoboy_id}",
        "motoboy_id": motoboy_id,
        "restaurante_id": restaurante_id,
        "type": "motoboy_pwa",
        "jti": jti,
        "exp": expire
    }
    return jwt.encode(to_encode, settings.SECRET_KEY, algorithm=settings.ALGORITHM)


def verify_motoboy_token(token: str, db: Optional[Any] = None) -> dict:
    """Valida o token temporário do motoboy, checando assinatura, expiração e status de revogação no banco."""
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token do entregador não fornecido."
        )
    try:
        payload = jwt.decode(token, settings.SECRET_KEY, algorithms=[settings.ALGORITHM])
        if payload.get("type") != "motoboy_pwa":
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Tipo de token inválido."
            )
        motoboy_id = payload.get("motoboy_id")
        restaurante_id = payload.get("restaurante_id")
        jti = payload.get("jti")
        if not motoboy_id or not restaurante_id:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Dados do entregador incompletos no token."
            )

        # Checar revogação no banco de dados se a sessão db for fornecida e jti existir
        if db is not None and jti:
            from .database import tenant_session_scope
            from .models import Motoboy, MotoboyTokenAtivo
            with tenant_session_scope(db, int(restaurante_id)):
                token_db = db.query(MotoboyTokenAtivo).filter(
                    MotoboyTokenAtivo.jti == jti,
                    MotoboyTokenAtivo.motoboy_id == int(motoboy_id),
                    MotoboyTokenAtivo.restaurante_id == int(restaurante_id)
                ).first()
                if not token_db or token_db.revogado:
                    raise HTTPException(
                        status_code=status.HTTP_401_UNAUTHORIZED,
                        detail="Link do entregador foi revogado ou é inválido. Solicite um novo link no Caixa."
                    )
                motoboy_rec = db.query(Motoboy).filter(
                    Motoboy.id == int(motoboy_id),
                    Motoboy.restaurante_id == int(restaurante_id),
                ).first()
                if not motoboy_rec or not motoboy_rec.ativo:
                    raise HTTPException(
                        status_code=status.HTTP_401_UNAUTHORIZED,
                        detail="Entregador inativo ou não encontrado. Solicite novo acesso no Caixa."
                    )

        return {"motoboy_id": int(motoboy_id), "restaurante_id": int(restaurante_id), "jti": jti}
    except jwt.ExpiredSignatureError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Link do entregador expirou (válido por 4 horas). Solicite um novo link no Caixa."
        )
    except jwt.PyJWTError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Link de entregador inválido."
        )


import threading
import time
from collections import OrderedDict

class IPRateLimiter:
    """Rate limiter em memória thread-safe e limitado com janela deslizante configurável."""
    def __init__(self, requests_per_minute: int = 30, max_entries: int = 8192, window_seconds: float = 60.0):
        self.requests_per_minute = requests_per_minute
        self.max_entries = max_entries
        self.window_seconds = max(1.0, float(window_seconds))
        self.history: OrderedDict[str, list[float]] = OrderedDict()
        self._lock = threading.Lock()

    def check(self, request: Any, *, key_suffix: str = ""):
        from .services.client_ip import resolve_client_ip

        client_ip = resolve_client_ip(request)
        bucket_key = f"{client_ip}|{key_suffix}" if key_suffix else client_ip
        now = time.time()
        cutoff = now - self.window_seconds

        with self._lock:
            timestamps = [t for t in self.history.get(bucket_key, ()) if t > cutoff]
            if len(timestamps) >= self.requests_per_minute:
                if timestamps:
                    self.history[bucket_key] = timestamps
                    self.history.move_to_end(bucket_key)
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail="Muitas requisições. Aguarde um momento antes de tentar novamente."
                )
            timestamps.append(now)
            self.history[bucket_key] = timestamps
            self.history.move_to_end(bucket_key)
            while len(self.history) > self.max_entries:
                self.history.popitem(last=False)

motoboy_rate_limiter = IPRateLimiter(requests_per_minute=30)
