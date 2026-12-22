import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import test, { beforeEach } from 'node:test';
import {clearOperatorSession,getOperatorAccessToken,getOperatorSession,getPersistedOperationalPortal,saveOperatorSession} from '../src/utils/authSession';

function storage() {
  const values = new Map<string,string>();
  return {getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>values.set(key,String(value)),removeItem:(key:string)=>values.delete(key),clear:()=>values.clear()};
}
function useTab(tab:ReturnType<typeof storage>) { (globalThis as any).sessionStorage = tab; }
(globalThis as any).localStorage = storage();
beforeEach(()=>{localStorage.clear();useTab(storage());});
const user=(id:string,restaurante_id:number,role='caixa')=>({id,nome:id,restaurante_id,role});

test('sessão mínima completa e aliases ficam exclusivamente na aba',({mock})=>{
  // The expiry can contain the same digits as the private phone number.
  const expiresAt = 1_798_999_999_768;
  const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
  mock.method(Date, 'now', () => expiresAt - thirtyDaysMs);
  saveOperatorSession('token-a',{...user('caixa-a',1),email:'private@example.test',telefone:'999999',password_hash:'secret'});
  const raw=sessionStorage.getItem('koma_operator_session_caixa')!;
  assert.deepEqual(JSON.parse(raw), {
    token: 'token-a',
    user: user('caixa-a', 1),
    expiresAt,
  });
  assert.equal(localStorage.getItem('koma_operator_session_caixa'),null);
  assert.equal(localStorage.getItem('koma_caixa_token'),null);
  assert.equal(getPersistedOperationalPortal(),'caixa');
  assert.equal(getOperatorAccessToken(),'token-a');
});

for(const role of ['caixa','garcom','cozinha']) test(`duas abas de ${role} mantêm restaurantes e tokens independentes`,()=>{
  const a=storage(), b=storage();
  useTab(a);saveOperatorSession('token-a',user('a',5,role));
  useTab(b);assert.equal(getPersistedOperationalPortal(),null);saveOperatorSession('token-b',user('b',2,role));
  useTab(a);assert.equal(getOperatorSession()?.user.restaurante_id,5);assert.equal(getOperatorAccessToken(),'token-a');
  useTab(b);assert.equal(getOperatorSession()?.user.restaurante_id,2);clearOperatorSession();assert.equal(getOperatorAccessToken(),'');
  useTab(a);assert.equal(getOperatorAccessToken(),'token-a');assert.equal(getOperatorSession()?.user.id,'a');
});

test('aba de garçom não muda com login de caixa e troca de conta em outra aba',()=>{
  const a=storage(), b=storage();
  useTab(a);saveOperatorSession('waiter',user('waiter',1,'garcom'));
  useTab(b);saveOperatorSession('cashier',user('cashier',1));saveOperatorSession('other',user('other',5));
  useTab(a);assert.equal(getPersistedOperationalPortal(),'garcom');assert.equal(getOperatorAccessToken(),'waiter');
});

test('JWT expirado encerra somente a aba dona da sessão',()=>{
  const a=storage(),b=storage();
  useTab(a);saveOperatorSession('valid',user('a',1));
  useTab(b);const token='header.'+Buffer.from(JSON.stringify({exp:Math.floor(Date.now()/1000)-1})).toString('base64url')+'.signature';
  saveOperatorSession(token,user('b',2));assert.equal(getOperatorSession(),null);assert.equal(sessionStorage.getItem('koma_caixa_token'),null);
  useTab(a);assert.equal(getOperatorAccessToken(),'valid');
});

test('retirada do alias não ressuscita autenticação canônica',()=>{
  saveOperatorSession('waiter',user('waiter',1,'garcom'));sessionStorage.removeItem('koma_waiter_token');
  assert.equal(getOperatorAccessToken(),'');assert.equal(getPersistedOperationalPortal(),null);
});

test('logout preserva preferências compartilhadas e não adota token de outra aba antiga',()=>{
  localStorage.setItem('koma_font_size','grande');saveOperatorSession('own',user('own',5));
  localStorage.setItem('koma_caixa_token','other');
  assert.equal(getOperatorAccessToken(),'own');clearOperatorSession();
  assert.equal(localStorage.getItem('koma_font_size'),'grande');assert.equal(getOperatorAccessToken(),'');
});

test('troca de identidade limpa caches de restaurante somente nesta aba',()=>{
  saveOperatorSession('own',user('own',5));sessionStorage.setItem('koma_restaurant_name_v3','Restaurante 5');
  saveOperatorSession('other',user('other',2));assert.equal(sessionStorage.getItem('koma_restaurant_name_v3'),null);
});

test('trocar de loja ou sair descarta as últimas abas de Estoque e Cardápio online', () => {
  saveOperatorSession('token-a', user('a', 1));
  for (const endSession of [() => saveOperatorSession('token-b', user('a', 2)), () => clearOperatorSession()]) {
    sessionStorage.setItem('koma_estoque_last_subtab', 'inventario');
    sessionStorage.setItem('koma_cardapio_digital_last_subtab', 'cardapio_qr_links');
    endSession();
    assert.equal(sessionStorage.getItem('koma_estoque_last_subtab'), null);
    assert.equal(sessionStorage.getItem('koma_cardapio_digital_last_subtab'), null);
  }
});

test('expiração restaurada respeita vencimento real do JWT',()=>{
  const exp=Math.floor(Date.now()/1000)+600;
  const token='header.'+Buffer.from(JSON.stringify({exp})).toString('base64url')+'.signature';
  saveOperatorSession(token,user('own',5));assert.equal(getOperatorSession()?.expiresAt,exp*1000);
});

test('logout limpa contexto do restaurante antes de novo login na mesma aba',()=>{
  saveOperatorSession('old',user('old',5));sessionStorage.setItem('koma_restaurant_name_v3','Restaurante 5');
  sessionStorage.setItem('koma_settings_vFinal_v3','old-settings');clearOperatorSession();
  saveOperatorSession('new',user('new',2));
  assert.equal(sessionStorage.getItem('koma_restaurant_name_v3'),null);
  assert.equal(sessionStorage.getItem('koma_settings_vFinal_v3'),null);
});

test('admin no salão legado preserva restaurante e sessão local de garçom',()=>{
  saveOperatorSession('admin',user('admin',5,'admin'),'garcom');
  assert.equal(getPersistedOperationalPortal(),'garcom');
  assert.equal(getOperatorSession()?.user.restaurante_id,5);
  assert.equal(getOperatorAccessToken(),'admin');
});

for (const missing of ['id', 'nome', 'role']) test(`sessão incompleta sem ${missing} exige login e preserva outra aba`, () => {
  const intact = storage(), broken = storage();
  useTab(intact); saveOperatorSession('intact', user('intact', 2));
  useTab(broken); saveOperatorSession('incomplete', user('incomplete', 5, 'admin'));
  const session = JSON.parse(sessionStorage.getItem('koma_operator_session_caixa')!);
  delete session.user[missing];
  sessionStorage.setItem('koma_operator_session_caixa', JSON.stringify(session));
  assert.equal(getOperatorSession(), null);
  assert.equal(getPersistedOperationalPortal(), null);
  assert.equal(sessionStorage.getItem('koma_caixa_token'), null);
  useTab(intact); assert.equal(getOperatorAccessToken(), 'intact');
});

test('consultar uma sessão válida não regrava seu registro ou aliases', () => {
  saveOperatorSession('read-only', user('reader', 5));
  const tab = sessionStorage;
  const original = tab.setItem;
  let writes = 0;
  tab.setItem = (...args) => { writes++; original(...args); };
  for (let i=0;i<30;i++) assert.equal(getOperatorAccessToken(), 'read-only');
  assert.equal(writes, 0);
});

test('identidade de garçom não pode restaurar sessão de caixa', () => {
  saveOperatorSession('scoped', user('waiter', 5, 'garcom'));
  const snapshot = sessionStorage.getItem('koma_operator_session_garcom')!;
  sessionStorage.setItem('koma_operator_session_caixa', snapshot);
  sessionStorage.setItem('koma_caixa_token', 'scoped');
  sessionStorage.setItem('koma_active_operational_portal', 'caixa');
  assert.equal(getOperatorSession(), null);
});

test('armazenamento de aba bloqueado não adota autenticação compartilhada', () => {
  localStorage.setItem('koma_caixa_token','shared');
  const original = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', { configurable:true, get(){throw new Error('blocked');} });
  try {
    assert.equal(getOperatorSession(),null);
    assert.equal(getPersistedOperationalPortal(),null);
    assert.doesNotThrow(()=>clearOperatorSession());
    assert.throws(()=>saveOperatorSession('new',user('new',5)),/guardar a sessão nesta aba/);
  } finally { Object.defineProperty(globalThis, 'sessionStorage', original!); }
});

test('falha de escrita não deixa registro canônico parcial autenticado', () => {
  const tab = sessionStorage;
  tab.setItem = () => { throw new Error('quota'); };
  assert.throws(()=>saveOperatorSession('new',user('new',5)),/guardar a sessão nesta aba/);
  assert.equal(getOperatorSession(),null);
});

test('login e logout notificam somente a janela atual, sem polling', async () => {
  const {subscribeOperatorSession}=await import('../src/utils/authSession');
  const beforeWindow=(globalThis as any).window,beforeDocument=(globalThis as any).document;
  const tabWindow=new EventTarget(),tabDocument=Object.assign(new EventTarget(),{visibilityState:'visible'});
  (globalThis as any).window=tabWindow;(globalThis as any).document=tabDocument;
  let notifications=0;const stop=subscribeOperatorSession(()=>notifications++);
  try {
    saveOperatorSession('events',user('events',5));assert.equal(notifications,1);
    clearOperatorSession();assert.equal(notifications,2);
    stop();tabWindow.dispatchEvent(new Event('focus'));assert.equal(notifications,2);
  } finally {stop();(globalThis as any).window=beforeWindow;(globalThis as any).document=beforeDocument;}
});
