import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { basename, extname, resolve } from 'node:path';
import { createHash, timingSafeEqual } from 'node:crypto';
import { forwardOperatorBrowser } from '../../functions/operator-browser-gateway.mjs';
const origin = process.env.KOMA_BROWSER_SESSION_QA_ORIGIN;
const api = 'http://127.0.0.1:8397';
const access = Buffer.from(process.env.KOMA_QA_ACCESS_SHA256, 'hex');
const base = resolve('dist');
const mime = { '.html':'text/html', '.js':'application/javascript', '.css':'text/css', '.png':'image/png', '.svg':'image/svg+xml', '.woff2':'font/woff2', '.webmanifest':'application/manifest+json', '.webp':'image/webp', '.ico':'image/x-icon', '.json':'application/json' };
const name = 'KÔMA | Restaurante fictício';
function json(res, body, status=200) {
  res.writeHead(status, {'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(body));
}
function headers(req, overrides={}) {
  const out = new Headers(Object.entries(req.headers).filter(([k,v]) => typeof v === 'string' && !['authorization','host','connection','transfer-encoding'].includes(k)));
  for (const [k,v] of Object.entries(overrides)) out.set(k,v);
  return out;
}
async function finish(res, upstream) {
  const h = Object.fromEntries(upstream.headers);
  delete h['content-length'];
  if (upstream.headers.getSetCookie().length) h['set-cookie']=upstream.headers.getSetCookie();
  res.writeHead(upstream.status,h);
  res.end(upstream.status===204 ? undefined : Buffer.from(await upstream.arrayBuffer()));
}
createServer(async (req,res) => {
  res.setHeader('Cache-Control','private, no-store');
  res.setHeader('X-Robots-Tag','noindex, nofollow');
  res.setHeader('X-Content-Type-Options','nosniff');
  try {
    if (req.headers.host !== new URL(origin).host) return res.writeHead(404).end();
    const url = new URL(req.url,origin);
    const encoded = createHash('sha256').update(req.headers.authorization || '').digest();
    let ok = encoded.length === access.length && timingSafeEqual(encoded,access);
    // Browsers use HTTP Basic for the outer gate, but the operational SPA
    // supplies its canonical Bearer for APIs. Only its one synthetic identity
    // is accepted: unrelated, real, malformed or revoked credentials are denied.
    if (!ok && /^Bearer [A-Za-z0-9._-]{16,4000}$/.test(req.headers.authorization || '')) {
      const v = await fetch(api+'/__valid',{headers:{authorization:req.headers.authorization},signal:AbortSignal.timeout(3500)});
      ok=v.ok;
    }
    if (!ok) return res.writeHead(401,{'WWW-Authenticate':'Basic realm="KOMA QA temporario"'}).end('Ambiente privado de teste. Não use sua senha real.');
    if (url.pathname === '/qa-status') return json(res,{mode:'synthetic',build:process.env.KOMA_QA_SHA});
    if (req.method === 'POST' && (url.pathname.startsWith('/api/operator-browser/') || url.pathname === '/auth/login')) {
      let size=0; const chunks=[];
      for await(const chunk of req){size+=chunk.length;if(size>8192) return res.writeHead(413).end();chunks.push(chunk);}
      const body=Buffer.concat(chunks);
      if (url.pathname === '/auth/login') {
        if (req.headers.origin !== origin) return res.writeHead(403).end();
        return await finish(res,await fetch(api+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body,signal:AbortSignal.timeout(3500)}));
      }
      const request = new Request(url,{method:'POST',headers:headers(req,{'cf-connecting-ip':'192.0.2.20'}),body:body.length?body:undefined});
      return await finish(res,await forwardOperatorBrowser(request,{enabled:true,appOrigin:origin,apiOrigin:api,edgeKey:process.env.KOMA_BROWSER_SESSION_EDGE_KEY}));
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405).end();
    if (url.pathname.startsWith('/api/operator-browser/')) return res.writeHead(404).end();
    const isPage=req.headers['sec-fetch-mode']==='navigate' || (req.headers.accept || '').includes('text/html');
    if (isPage && (url.pathname==='/' || /^\/ir\/[a-z0-9_]+$/.test(url.pathname))) {
      return res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(await readFile(resolve(base,'index.html')));
    }
    if (/^\/assets\/[a-zA-Z0-9_./@-]+$/.test(url.pathname) || /^\/[a-zA-Z0-9_@.-]+\.(png|svg|ico|webmanifest|webp|jpg|js|css)$/.test(url.pathname)) {
      const p=resolve(base,'.'+url.pathname);
      if (!p.startsWith(base+'/')) return res.writeHead(404).end();
      try { if ((await stat(p)).isFile()) return res.writeHead(200,{'Content-Type':mime[extname(p)]||'application/octet-stream'}).end(req.method==='HEAD'?undefined:await readFile(p)); } catch {}
      return res.writeHead(404).end();
    }
    if (url.pathname === '/api/onboarding/status') return json(res,{restaurant:{id:'99001',name,slug:'qa-ficticio',plan:'pro'},trial:{status:'active',daysRemaining:7},onboarding:{releaseState:'released',operationReleased:true},counts:{products:1,orders:0},readiness:{operationReleased:true,readyToOperate:true,blockers:[]}});
    if (url.pathname === '/caixa/configuracoes') return json(res,{plano:'pro',plano_efetivo:'pro',entitlements:{printing:true,kds:true,waiter_app:true,inventory:true,advanced_reports:true},delivery_ativo:true});
    if (url.pathname === '/cardapio-digital/config') return json(res,{id:99001,nome:name,slug:'qa-ficticio',delivery_ativo:true,horarios_funcionamento:[]});
    if (url.pathname === '/produtos/catalogo') return json(res,{categorias:[],produtos:[]});
    if (url.pathname === '/caixa/turno-atual') return json(res,null);
    if (url.pathname === '/caixa/turno-atual/resumo') return json(res,{total_vendas:0,comandas_abertas_count:0});
    return json(res,[]);
  } catch { if (!res.headersSent) res.writeHead(502);res.end('QA temporária indisponível'); }
}).listen(8377,'127.0.0.1');
