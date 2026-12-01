"""Temporary local QA composition, never committed or served without access gate."""
import os
from fastapi import FastAPI, Header, HTTPException
from app.database import SessionLocal, tenant_session_scope
from app.models import Restaurante, Usuario
from app.routes import auth, operator_browser
from app.security import _authenticated_user_from_token

assert os.environ.get("KOMA_PRIVATE_QA") == "1"
assert os.environ["DATABASE_URL"].endswith("/koma_browser_qa_test")
with SessionLocal(restaurante_id=99001) as s, tenant_session_scope(s, 99001):
    s.add(Restaurante(id=99001, nome="KÔMA | Restaurante fictício", plano="pro", saas_status="active"))
    s.add(Usuario(id="demo-session-cashier", restaurante_id=99001, nome="Caixa de teste", email="qa-sessao@example.test",
                  senha_hash=os.environ["KOMA_QA_PASSWORD_BCRYPT"], cargo="caixa", status="ativo"))
    s.commit()

app = FastAPI(openapi_url=None, docs_url=None, redoc_url=None)
app.include_router(operator_browser.router)
app.add_api_route('/auth/login', auth.login, methods=['POST'])

@app.get('/__ping')
def ping():
    return {"kind":"qa-ready"}

@app.get('/__valid')
def valid(authorization: str = Header(default="")):
    if not authorization.startswith("Bearer "):
        raise HTTPException(401)
    with SessionLocal(restaurante_id=99001) as s, tenant_session_scope(s, 99001):
        u = _authenticated_user_from_token(authorization[7:], s)
        if u.id != "demo-session-cashier" or u.restaurante_id != 99001:
            raise HTTPException(403)
        return {"restaurante_id": 99001}
