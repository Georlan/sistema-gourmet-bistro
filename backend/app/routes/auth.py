from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, status
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from typing import List
import uuid
import datetime
import logging
import re

from ..database import bind_session_to_tenant, get_db, current_restaurante_id, require_tenant_id
from ..models import ActivityLog, Restaurante, Usuario, Motoboy, MotoboyTokenAtivo
from ..schemas import LoginRequest, LoginResponse, UsuarioAccessUpdate, UsuarioResponse, AtivarContaRequest
from ..security import (
    create_access_token,
    get_current_user,
    get_password_hash,
    get_user_token_version,
    qa_staff_access_remaining,
    require_permission,
    revoke_user_sessions,
    verify_password,
)
from ..services.client_ip import resolve_client_ip
from ..services.courier_realtime import queue_courier_revocation
from ..services.staff_login_rate_limit import (
    clear_staff_login_failures,
    record_staff_login_failure,
    record_unknown_staff_login_failure,
    staff_login_is_blocked,
    unknown_staff_login_is_blocked,
)
from ..services.team_invitations import enqueue_invite, with_delivery_status
from ..schemas import TeamInviteResend
from ..services.plan_entitlements import (
    ENTITLEMENT_WAITER_APP,
    require_plan_entitlement,
)
from ..websocket_manager import manager

logger = logging.getLogger("koma.auth")


def _require_waiter_app_for_user(db: Session, usuario: Usuario) -> None:
    role = str(usuario.role or usuario.cargo or "").strip().lower()
    if role != "garcom":
        return
    require_plan_entitlement(
        db,
        int(usuario.restaurante_id),
        ENTITLEMENT_WAITER_APP,
        detail="App do Garçom não disponível no plano atual.",
    )


router = APIRouter(
    prefix="/auth",
    tags=["Autenticação"]
)


_DUMMY_PASSWORD_HASH = get_password_hash("koma-anti-timing-dummy-password-2026")


def _client_ip(request: Request) -> str:
    return getattr(request.state, "operator_edge_client_ip", None) or resolve_client_ip(request)


def _lookup_users_before_tenant(
    db: Session,
    identifier: str,
    restaurante_id: int | None = None,
):
    """Resolve candidatos mínimos antes de o RLS conhecer o restaurante.

    Um identificador pode pertencer legitimamente a contas de restaurantes
    diferentes. Por isso esta etapa nunca escolhe uma linha com ``LIMIT 1``:
    a senha (e, quando informado, o tenant) precisa produzir uma identidade
    inequívoca antes de vincular a sessão ao restaurante.
    """
    if db.get_bind().dialect.name == "postgresql":
        return db.execute(
            text(
                "SELECT id, restaurante_id, senha_hash "
                "FROM koma_internal.auth_user_candidates(:identifier, :restaurante_id)"
            ),
            {
                "identifier": identifier,
                "restaurante_id": restaurante_id,
            },
        ).mappings().all()
    # O fallback SQLite precisa ignorar o filtro ORM de tenant exatamente como
    # a função interna do PostgreSQL. Retorna somente os três campos mínimos.
    return db.execute(
        text(
            """
            SELECT id, restaurante_id, senha_hash
            FROM usuarios
            WHERE (
                    lower(coalesce(email, '')) = :identifier
                 OR lower(coalesce(telefone, '')) = :identifier
            )
              AND (:restaurante_id IS NULL OR restaurante_id = :restaurante_id)
            ORDER BY restaurante_id, id
            LIMIT 10
            """
        ),
        {
            "identifier": identifier,
            "restaurante_id": restaurante_id,
        },
    ).mappings().all()


def _select_login_identity(candidates, password: str):
    """Seleciona uma única conta pela senha sem assumir um tenant arbitrário."""
    matches = [
        candidate
        for candidate in candidates
        if candidate.get("senha_hash")
        and verify_password(password, candidate["senha_hash"])
    ]
    if not matches:
        return None
    if len(matches) > 1:
        restaurant_ids = sorted({
            int(candidate["restaurante_id"])
            for candidate in matches
            if isinstance(candidate.get("restaurante_id"), int)
            and candidate["restaurante_id"] > 0
        })
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": "restaurant_selection_required",
                "message": (
                    "Este login está associado a mais de um restaurante. "
                    "Selecione o estabelecimento para continuar."
                ),
                "restaurante_ids": restaurant_ids,
            },
        )
    return matches[0]


def _login_restaurant_options(db: Session, restaurant_ids) -> list[dict]:
    valid_ids = sorted({
        int(value)
        for value in restaurant_ids
        if isinstance(value, int) and value > 0
    })
    if not valid_ids:
        return []
    rows = (
        db.query(Restaurante.id, Restaurante.nome)
        .filter(Restaurante.id.in_(valid_ids))
        .order_by(Restaurante.id)
        .all()
    )
    names = {int(row.id): str(row.nome or "").strip() for row in rows}
    return [
        {"id": restaurant_id, "nome": names.get(restaurant_id) or f"Restaurante {restaurant_id}"}
        for restaurant_id in valid_ids
    ]


def _login_user_payload(usuario: Usuario) -> dict:
    """Contrato único de identidade retornado por login e ativação."""
    return {
        "id": usuario.id,
        "nome": usuario.nome,
        "usuario": usuario.usuario,
        "email": usuario.email,
        "telefone": usuario.telefone,
        "role": usuario.role,
        "cargo": getattr(usuario, "cargo", None) or usuario.role,
        "restaurante_id": usuario.restaurante_id,
        "status": usuario.status,
    }


def _lookup_invite_before_tenant(db: Session, token: str):
    if db.get_bind().dialect.name == "postgresql":
        return db.execute(
            text("SELECT id, restaurante_id FROM koma_internal.auth_invite(:token)"),
            {"token": token},
        ).mappings().first()
    return db.execute(
        text(
            """
            SELECT id, restaurante_id
            FROM usuarios
            WHERE token_convite = :token
            LIMIT 1
            """
        ),
        {"token": token},
    ).mappings().first()

@router.post("/login", response_model=LoginResponse)
def login(
    login_data: LoginRequest,
    request: Request,
    db: Session = Depends(get_db),
):
    """
    Realiza a autenticação do usuário por e-mail ou telefone.
    Retorna o token JWT e as informações do usuário.
    """
    username_val = (login_data.username or "").strip().lower()
    client_ip = _client_ip(request)
    candidates = _lookup_users_before_tenant(
        db,
        username_val,
        login_data.restaurante_id,
    )
    candidate_restaurants = [candidate.get("restaurante_id") for candidate in candidates]

    if (
        candidates
        and staff_login_is_blocked(
            db,
            candidate_restaurants,
            identifier=username_val,
            client_ip=client_ip,
        )
    ) or (
        not candidates
        and unknown_staff_login_is_blocked(
            identifier=username_val,
            client_ip=client_ip,
        )
    ):
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Muitas tentativas de login. Aguarde alguns minutos e tente novamente.",
        )

    if not candidates:
        # Equaliza o custo de CPU com uma verificação bcrypt real antes de falhar.
        verify_password(login_data.password or "", _DUMMY_PASSWORD_HASH)

    try:
        identity = _select_login_identity(candidates, login_data.password)
    except HTTPException as exc:
        if (
            exc.status_code == status.HTTP_409_CONFLICT
            and isinstance(exc.detail, dict)
            and exc.detail.get("code") == "restaurant_selection_required"
        ):
            exc.detail["restaurantes"] = _login_restaurant_options(
                db,
                exc.detail.get("restaurante_ids") or [],
            )
        raise
    if not identity:
        if candidates:
            blocked = record_staff_login_failure(
                db,
                candidate_restaurants,
                identifier=username_val,
                client_ip=client_ip,
            )
        else:
            blocked = record_unknown_staff_login_failure(
                identifier=username_val,
                client_ip=client_ip,
            )
        if blocked:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Muitas tentativas de login. Aguarde alguns minutos e tente novamente.",
            )
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Usuário ou senha incorretos"
        )

    restaurante_id = identity["restaurante_id"]
    if not isinstance(restaurante_id, int) or restaurante_id <= 0:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Usuário ou senha incorretos"
        )

    bind_session_to_tenant(db, restaurante_id)
    tenant_context = current_restaurante_id.set(restaurante_id)
    try:
        user_query = db.query(Usuario).filter(Usuario.id == identity["id"])
        if username_val.endswith("@koma.invalid"):
            user_query = user_query.with_for_update()
        usuario = user_query.first()
        if not usuario or usuario.senha_hash != identity["senha_hash"]:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Usuário ou senha incorretos"
            )

        status_val = str(usuario.status or "pendente_ativacao").lower().strip()
        if status_val != "ativo":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Conta de usuário pendente, inativa ou bloqueada.",
            )

        qa_remaining = qa_staff_access_remaining(usuario)
        if qa_remaining is not None and qa_remaining <= datetime.timedelta():
            raise HTTPException(status_code=401, detail="Acesso provisório expirado.")

        _require_waiter_app_for_user(db, usuario)

        # Materializa o payload antes de limpar o bucket. O cleanup pode encerrar a
        # transação de leitura atual, então não mantemos dependência de atributos ORM
        # depois desse ponto.
        token_version = get_user_token_version(
            db,
            user_id=usuario.id,
            restaurante_id=usuario.restaurante_id,
        )
        access_token = create_access_token(
            subject=usuario.id,
            restaurante_id=usuario.restaurante_id,
            token_version=token_version,
            expires_delta=qa_remaining,
        )
        user_data = _login_user_payload(usuario)
    finally:
        current_restaurante_id.reset(tenant_context)

    clear_staff_login_failures(
        db,
        restaurante_id,
        identifier=username_val,
        client_ip=client_ip,
    )

    return {
        "access_token": access_token,
        "token_type": "bearer",
        "garcom": user_data,
        "usuario": user_data
    }


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
def logout(
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """Revoga sessões e desconecta WebSockets ativos do usuário autenticado."""
    if getattr(current_user, "is_support_mode", False):
        from ..support_models import SupportSession
        session_id = str(getattr(current_user, "support_session_id", ""))
        operator = str(getattr(current_user, "support_operator", ""))
        rec = db.query(SupportSession).filter(
            SupportSession.id == session_id,
            SupportSession.restaurante_id == current_user.restaurante_id,
            SupportSession.status == "active",
        ).first()
        if rec:
            rec.status = "ended"
            rec.ended_at = datetime.datetime.now(datetime.timezone.utc)
        db.info.setdefault("revoked_websocket_sessions", set()).add(
            (int(current_user.restaurante_id), f"support:{operator}")
        )
        db.commit()
        return

    revoke_user_sessions(
        db,
        user_id=current_user.id,
        restaurante_id=current_user.restaurante_id,
    )
    motoboy = db.query(Motoboy).filter(
        Motoboy.restaurante_id == current_user.restaurante_id,
        Motoboy.usuario_id == current_user.id,
    ).first()
    if motoboy:
        db.query(MotoboyTokenAtivo).filter(
            MotoboyTokenAtivo.motoboy_id == motoboy.id,
            MotoboyTokenAtivo.restaurante_id == current_user.restaurante_id,
            MotoboyTokenAtivo.revogado == False,
        ).update({MotoboyTokenAtivo.revogado: True})
        queue_courier_revocation(db, current_user.restaurante_id, motoboy.id)
    db.commit()


@router.post("/ativar", response_model=LoginResponse)
def ativar_conta(
    payload: AtivarContaRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
):
    """
    Ativa a conta do usuário através do token_convite.
    Recebe email e senha, valida unicidade do e-mail, salva a senha e mude o status para 'ativo'.
    Retorna o token JWT e dados do usuário para login automático.
    """
    from datetime import datetime, timezone

    token_str = payload.token_convite.strip()
    email_clean = payload.email.strip().lower()

    if not email_clean or "@" not in email_clean:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Informe um e-mail válido para a conta."
        )

    now_utc = datetime.now(timezone.utc)

    identity = _lookup_invite_before_tenant(db, token_str)
    if not identity or not isinstance(identity["restaurante_id"], int):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Link de ativação inválido ou expirado"
        )

    restaurante_id = identity["restaurante_id"]
    bind_session_to_tenant(db, restaurante_id)
    tenant_context = current_restaurante_id.set(restaurante_id)
    try:
        usuario = db.query(Usuario).filter(Usuario.id == identity["id"]).with_for_update().first()
        if not usuario or usuario.token_convite != token_str:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Link de ativação inválido ou expirado"
            )

        if usuario.status != "pendente_ativacao":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Esta conta já foi ativada previamente."
            )

        _require_waiter_app_for_user(db, usuario)

        if usuario.token_expira_em is not None:
            token_exp = usuario.token_expira_em
            if token_exp.tzinfo is None:
                token_exp = token_exp.replace(tzinfo=timezone.utc)
            if now_utc > token_exp:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Link de ativação inválido ou expirado"
                )

        # A sessão já está vinculada ao restaurante do convite; portanto esta
        # consulta valida duplicidade somente dentro do tenant correto.
        existente_email = db.query(Usuario).filter(Usuario.email == email_clean).first()
        if existente_email and existente_email.id != usuario.id:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Este e-mail já está cadastrado neste estabelecimento."
            )

        usuario.email = email_clean
        usuario.senha_hash = get_password_hash(payload.senha)
        usuario.status = "ativo"
        usuario.token_convite = None
        usuario.token_expira_em = None

        try:
            db.commit()
            db.refresh(usuario)
        except IntegrityError as exc:
            db.rollback()
            logger.warning(
                "Conflito de integridade ao ativar usuário %s no restaurante %s: %s",
                identity["id"],
                restaurante_id,
                exc,
            )
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=(
                    "Não foi possível ativar a conta porque o e-mail ou telefone "
                    "já está em uso neste estabelecimento."
                ),
            ) from exc

        background_tasks.add_task(
            manager.broadcast,
            {
                "event": "team_updated",
                "detail": {"action": "activated", "user_id": usuario.id},
            },
            restaurante_id=usuario.restaurante_id,
            target_audience="internal",
        )

        token_version = get_user_token_version(
            db,
            user_id=usuario.id,
            restaurante_id=usuario.restaurante_id,
        )
        access_token = create_access_token(
            subject=usuario.id,
            restaurante_id=usuario.restaurante_id,
            token_version=token_version,
        )
        user_data = _login_user_payload(usuario)
    finally:
        current_restaurante_id.reset(tenant_context)

    return {
        "access_token": access_token,
        "token_type": "bearer",
        "garcom": user_data,
        "usuario": user_data
    }


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
def logout(
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """Revoga sessões e desconecta WebSockets ativos do usuário autenticado."""
    if getattr(current_user, "is_support_mode", False):
        from ..support_models import SupportSession
        session_id = str(getattr(current_user, "support_session_id", ""))
        operator = str(getattr(current_user, "support_operator", ""))
        rec = db.query(SupportSession).filter(
            SupportSession.id == session_id,
            SupportSession.restaurante_id == current_user.restaurante_id,
            SupportSession.status == "active",
        ).first()
        if rec:
            rec.status = "ended"
            rec.ended_at = datetime.datetime.now(datetime.timezone.utc)
        db.info.setdefault("revoked_websocket_sessions", set()).add(
            (int(current_user.restaurante_id), f"support:{operator}")
        )
        db.commit()
        return

    revoke_user_sessions(
        db,
        user_id=current_user.id,
        restaurante_id=current_user.restaurante_id,
    )
    motoboy = db.query(Motoboy).filter(
        Motoboy.restaurante_id == current_user.restaurante_id,
        Motoboy.usuario_id == current_user.id,
    ).first()
    if motoboy:
        db.query(MotoboyTokenAtivo).filter(
            MotoboyTokenAtivo.motoboy_id == motoboy.id,
            MotoboyTokenAtivo.restaurante_id == current_user.restaurante_id,
            MotoboyTokenAtivo.revogado == False,
        ).update({MotoboyTokenAtivo.revogado: True})
        queue_courier_revocation(db, current_user.restaurante_id, motoboy.id)
    db.commit()

@router.get("/usuarios", response_model=List[UsuarioResponse])
def get_usuarios(
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("equipe:administrar"))
):
    """Retorna todos os usuários cadastrados (garçons, caixas, admins)."""
    return with_delivery_status(db, db.query(Usuario).filter(
        Usuario.restaurante_id == current_user.restaurante_id,
        Usuario.removed_at.is_(None),
    ).all(), current_user.restaurante_id)

@router.patch("/usuarios/{user_id}", response_model=UsuarioResponse)
def update_usuario_access(
    user_id: str,
    payload: UsuarioAccessUpdate,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("equipe:administrar")),
):
    """Altera função/status sem permitir criação indireta de administradores."""
    if user_id == current_user.id:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Altere o acesso de outra pessoa da equipe; seu próprio acesso não pode ser modificado aqui.",
        )

    usuario = db.query(Usuario).filter(
        Usuario.id == user_id,
        Usuario.restaurante_id == current_user.restaurante_id,
        Usuario.removed_at.is_(None),
    ).with_for_update().first()
    if not usuario:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Usuário não encontrado.")

    target_role = (usuario.role or usuario.cargo or "").lower().strip()
    actor_role = (current_user.role or current_user.cargo or "").lower().strip()
    if target_role in {"admin", "superadmin"} and actor_role not in {"admin", "superadmin"}:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Somente administradores podem alterar contas administrativas.",
        )

    next_role = str(payload.cargo or target_role).lower().strip()
    if next_role in {"admin", "superadmin"} and target_role not in {"admin", "superadmin"}:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Não é permitido promover contas para administrador por esta rota.",
        )
    next_status = payload.status or str(usuario.status or "pendente_ativacao").lower().strip()
    if str(next_role).lower().strip() == "garcom" and str(next_status).lower().strip() == "ativo":
        require_plan_entitlement(
            db,
            current_user.restaurante_id,
            ENTITLEMENT_WAITER_APP,
            detail="App do Garçom não disponível no plano atual.",
        )
    if usuario.status == "pendente_ativacao" and payload.status == "ativo":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Convite pendente precisa ser ativado pela própria pessoa antes de receber acesso.",
        )
    if payload.status == "ativo" and not usuario.senha_hash:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Este acesso ainda não possui credencial própria; reenvie o convite em vez de ativar manualmente.",
        )

    if target_role in {"admin", "superadmin"} and next_role not in {"admin", "superadmin"}:
        admin_rows = db.query(Usuario.id, Usuario.status).filter(
            Usuario.restaurante_id == current_user.restaurante_id,
            Usuario.cargo.in_(("admin", "superadmin")),
        ).with_for_update().all()
        remaining = any(
            admin_id != usuario.id and str(admin_status or "").lower().strip() == "ativo"
            for admin_id, admin_status in admin_rows
        )
        if not remaining:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="O restaurante deve manter pelo menos um administrador ativo.",
            )

    before_role = target_role
    before_status = str(usuario.status or "pendente_ativacao").lower().strip()
    sessions_revoked = False
    if payload.cargo is not None:
        usuario.cargo = payload.cargo
    if payload.status is not None:
        usuario.status = payload.status
        if payload.status == "inativo":
            usuario.token_convite = None
            usuario.token_expira_em = None
            if before_status == "ativo":
                revoke_user_sessions(
                    db,
                    user_id=usuario.id,
                    restaurante_id=current_user.restaurante_id,
                )
                sessions_revoked = True

    after_role = (usuario.role or usuario.cargo or "").lower().strip()
    after_status = str(usuario.status or "").lower().strip()
    if before_role == after_role and before_status == after_status:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Nenhuma alteração efetiva foi informada.")

    if before_role != after_role and before_status == "ativo" and not sessions_revoked:
        revoke_user_sessions(
            db,
            user_id=usuario.id,
            restaurante_id=current_user.restaurante_id,
        )

    # Sincronização canônica do perfil operacional de entregador
    if after_role == "motoboy":
        motoboy = db.query(Motoboy).filter(
            Motoboy.restaurante_id == current_user.restaurante_id,
            Motoboy.usuario_id == usuario.id,
        ).first()
        if motoboy:
            motoboy.ativo = (after_status != "inativo")
            motoboy.nome = usuario.nome
            if usuario.telefone:
                motoboy.telefone = usuario.telefone
            if after_status == "inativo":
                db.query(MotoboyTokenAtivo).filter(
                    MotoboyTokenAtivo.motoboy_id == motoboy.id,
                    MotoboyTokenAtivo.restaurante_id == current_user.restaurante_id,
                    MotoboyTokenAtivo.revogado == False,
                ).update({MotoboyTokenAtivo.revogado: True})
                queue_courier_revocation(db, current_user.restaurante_id, motoboy.id)
        else:
            tel_clean = re.sub(r"\D", "", usuario.telefone or "")
            motoboy_tel = db.query(Motoboy).filter(
                Motoboy.restaurante_id == current_user.restaurante_id,
                Motoboy.telefone == tel_clean,
            ).first() if tel_clean else None
            if motoboy_tel and (motoboy_tel.usuario_id is None or motoboy_tel.usuario_id == usuario.id):
                motoboy_tel.usuario_id = usuario.id
                motoboy_tel.nome = usuario.nome
                motoboy_tel.ativo = (after_status != "inativo")
            else:
                novo_mb = Motoboy(
                    restaurante_id=current_user.restaurante_id,
                    usuario_id=usuario.id,
                    nome=usuario.nome,
                    telefone=tel_clean or usuario.telefone or "",
                    ativo=(after_status != "inativo"),
                )
                db.add(novo_mb)
    else:
        motoboy = db.query(Motoboy).filter(
            Motoboy.restaurante_id == current_user.restaurante_id,
            Motoboy.usuario_id == usuario.id,
        ).first()
        if motoboy:
            motoboy.ativo = False
            db.query(MotoboyTokenAtivo).filter(
                MotoboyTokenAtivo.motoboy_id == motoboy.id,
                MotoboyTokenAtivo.restaurante_id == current_user.restaurante_id,
                MotoboyTokenAtivo.revogado == False,
            ).update({MotoboyTokenAtivo.revogado: True})
            queue_courier_revocation(db, current_user.restaurante_id, motoboy.id)

    db.add(ActivityLog(
        restaurante_id=current_user.restaurante_id,
        garcom_id=current_user.id,
        action="TEAM_ACCESS_UPDATE",
        details=(
            f"user_id={usuario.id}; cargo={before_role}->{after_role}; "
            f"status={before_status}->{after_status}"
        ),
    ))
    db.commit()
    db.refresh(usuario)

    background_tasks.add_task(
        manager.broadcast,
        {"event": "team_updated", "detail": {"action": "updated", "user_id": usuario.id}},
        restaurante_id=current_user.restaurante_id,
        target_audience="internal",
    )
    return usuario


@router.delete("/usuarios/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_usuario(
    user_id: str,
    background_tasks: BackgroundTasks,
    remover_cadastro: bool = False,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("equipe:administrar")),
):
    """Desativa um acesso preservando histórico e revogando sessões emitidas."""
    if user_id == current_user.id:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Não é possível desativar o próprio usuário autenticado.",
        )

    usuario = db.query(Usuario).filter(
        Usuario.id == user_id,
        Usuario.restaurante_id == current_user.restaurante_id,
    ).with_for_update().first()
    if not usuario:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Usuário não encontrado.")

    target_role = (usuario.role or usuario.cargo or "").lower().strip()
    actor_role = (current_user.role or current_user.cargo or "").lower().strip()
    if target_role in {"admin", "superadmin"} and actor_role not in {"admin", "superadmin"}:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Somente administradores podem desativar contas administrativas.",
        )

    if target_role in {"admin", "superadmin"}:
        admin_rows = db.query(Usuario.id, Usuario.status).filter(
            Usuario.restaurante_id == current_user.restaurante_id,
            Usuario.cargo.in_(("admin", "superadmin")),
        ).with_for_update().all()
        has_remaining_active_admin = any(
            admin_id != usuario.id and str(admin_status or "").lower().strip() == "ativo"
            for admin_id, admin_status in admin_rows
        )
        if not has_remaining_active_admin:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="O restaurante deve manter pelo menos um administrador ativo.",
            )

    before_status = str(usuario.status or "pendente_ativacao").lower().strip()
    if before_status != "inativo" or (remover_cadastro and usuario.removed_at is None):
        usuario.status = "inativo"
        usuario.token_convite = None
        usuario.token_expira_em = None
        if before_status == "ativo":
            revoke_user_sessions(
                db,
                user_id=usuario.id,
                restaurante_id=current_user.restaurante_id,
            )
        # Desativar perfil operacional de motoboy e revogar tokens de entrega
        motoboy = db.query(Motoboy).filter(
            Motoboy.restaurante_id == current_user.restaurante_id,
            Motoboy.usuario_id == usuario.id,
        ).first()
        if motoboy:
            motoboy.ativo = False
            db.query(MotoboyTokenAtivo).filter(
                MotoboyTokenAtivo.motoboy_id == motoboy.id,
                MotoboyTokenAtivo.restaurante_id == current_user.restaurante_id,
                MotoboyTokenAtivo.revogado == False,
            ).update({MotoboyTokenAtivo.revogado: True})
            queue_courier_revocation(db, current_user.restaurante_id, motoboy.id)

        if remover_cadastro:
            usuario.removed_at = datetime.datetime.now(datetime.timezone.utc)
            usuario.telefone = None
            usuario.email = None
            usuario.senha_hash = None

        db.add(ActivityLog(
            restaurante_id=current_user.restaurante_id,
            garcom_id=current_user.id,
            action="TEAM_MEMBER_REMOVE" if remover_cadastro else "TEAM_ACCESS_DEACTIVATE",
            details=f"user_id={usuario.id}; cargo={target_role}; status={before_status}->inativo",
        ))
        db.commit()

    background_tasks.add_task(
        manager.broadcast,
        {"event": "team_updated", "detail": {"action": "removed" if remover_cadastro else "deactivated", "user_id": user_id}},
        restaurante_id=current_user.restaurante_id,
        target_audience="internal",
    )
    return


# ----------------- PRIVACY REQUEST OPERATIONS -----------------
from pydantic import BaseModel, Field
from typing import Optional
from ..models import Comanda, RascunhoPedido, MensagemWhatsApp
from ..services.clientes import buscar_cliente_por_telefone

class GdprOptOutRequest(BaseModel):
    telefone: str = Field(min_length=8, max_length=32)
    nome: Optional[str] = None
    anonimizar: bool = True

@router.post("/gdpr/opt-out", status_code=status.HTTP_200_OK)
def gdpr_opt_out(
    req: GdprOptOutRequest,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("privacidade:administrar"))
):
    """Executa o escopo automatizado de uma solicitação de privacidade.

    Este fluxo não representa, sozinho, atendimento integral à LGPD. Dados
    financeiros, fiscais, backups e fornecedores devem seguir a política de
    retenção e a revisão manual do responsável pelo tratamento.
    """
    target_phone = req.telefone.strip()

    tenant_id = require_tenant_id()
    digits = re.sub(r"[^0-9]", "", target_phone)
    if not re.fullmatch(r"[+0-9() .-]+", target_phone) or not 8 <= len(digits) <= 15:
        raise HTTPException(422, "Informe um telefone válido.")
    messages = db.query(MensagemWhatsApp).filter_by(restaurante_id=tenant_id).all()
    matched_msgs = [msg for msg in messages if msg.cliente_telefone == target_phone]
    drafts = db.query(RascunhoPedido).filter_by(restaurante_id=tenant_id).all()
    matched_drafts = [draft for draft in drafts if draft.cliente_telefone == target_phone]

    # Older records without a customer link require individual review.
    national_phone = digits[2:] if len(digits) in {12, 13} and digits.startswith("55") else digits
    matched_comandas = []
    if req.nome and len(national_phone) in {10, 11}:
        customer = buscar_cliente_por_telefone(db, restaurante_id=tenant_id, telefone=national_phone)
        if customer is not None:
            matched_comandas = db.query(Comanda).filter_by(
                restaurante_id=tenant_id, cliente_id=customer.id,
            ).all()

    try:
        # Apply action
        if req.anonimizar:
            for msg in matched_msgs:
                msg.cliente_telefone = "ANONIMIZADO"
                msg.conteudo = "Mensagem removida por solicitação LGPD."
                msg.transcricao = "Removido."
            for d in matched_drafts:
                d.cliente_telefone = "ANONIMIZADO"
                d.conteudo_json = "{}"
                d.ia_sugestao_resposta = "Removido."
            for c in matched_comandas:
                c.identificador = "Cliente Anonimizado (LGPD)"

            detail_msg = "Anonimização concluída no escopo automatizado."
        else:
            # Hard delete
            for msg in matched_msgs:
                db.delete(msg)
            for d in matched_drafts:
                db.delete(d)
            for c in matched_comandas:
                c.identificador = "Cliente Anonimizado (LGPD)"

            detail_msg = "Remoção concluída no escopo automatizado."

        # Registra a operação sem reintroduzir o telefone do titular no log.
        log = ActivityLog(
            restaurante_id=current_restaurante_id.get(),
            garcom_id=current_user.id,
            action="PRIVACY_REQUEST",
            details=(
                f"{detail_msg} mensagens={len(matched_msgs)}; "
                f"rascunhos={len(matched_drafts)}; comandas={len(matched_comandas)}; "
                f"modo={'anonimizar' if req.anonimizar else 'remover'}."
            ),
        )
        db.add(log)
        db.commit()
    except HTTPException:
        raise
    except Exception:
        db.rollback()
        logger.exception("Falha ao processar dado sensível criptografado")
        raise HTTPException(
            status_code=500,
            detail="Erro ao processar dado sensível, contate o suporte."
        )

    return {
        "status": "success",
        "detail": detail_msg,
        "automated_scope": ["mensagens_whatsapp", "rascunhos_pedido", "identificador_comanda"],
        "manual_review_required": True,
    }


@router.post("/usuarios/{user_id}/reenviar-convite")
def reenviar_convite_usuario(
    user_id: str,
    background_tasks: BackgroundTasks,
    payload: TeamInviteResend | None = None,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("equipe:administrar"))
):
    """Renova e envia automaticamente o convite pelo WhatsApp."""
    import datetime

    restaurante_id = require_tenant_id()
    usuario = db.query(Usuario).filter(
        Usuario.id == user_id,
        Usuario.restaurante_id == restaurante_id,
    ).first()
    if not usuario:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Usuário não encontrado."
        )

    if usuario.status != "pendente_ativacao":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Este usuário já ativou sua conta."
        )

    email = payload.email if payload and payload.email else usuario.email
    if not email:
        raise HTTPException(status_code=400, detail="Informe o e-mail da pessoa para enviar o convite.")
    duplicate = db.query(Usuario).filter(Usuario.restaurante_id == restaurante_id,
        Usuario.email == email, Usuario.id != user_id).first()
    if duplicate:
        raise HTTPException(status_code=409, detail="Este e-mail já está cadastrado neste estabelecimento.")
    token_convite = str(uuid.uuid4())
    usuario.email = email
    usuario.token_convite = token_convite
    usuario.token_expira_em = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=24)
    nome_restaurante = db.query(Restaurante.nome).filter(Restaurante.id == restaurante_id).scalar() or "Kôma"
    enqueue_invite(db, usuario, nome_restaurante)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="E-mail indisponível para convite.")
    return {"message": "Convite colocado na fila de envio por e-mail.",
            "convite_agendado": True, "convite_email_status": "na_fila"}



# SmartPOS is part of this authenticated namespace, not a package import side effect.
from . import smartpos, smartpos_provider, smartpos_cash_projection

router.include_router(smartpos.router)
router.include_router(smartpos_provider.router)
router.include_router(smartpos_cash_projection.router)
