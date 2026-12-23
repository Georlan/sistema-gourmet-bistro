// Synthetic loopback-only issuer for the real Python MCP transport test.
// The clock/failure injection exists exclusively in this test bundle.
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
const issuer = 'https://issuer.example.com';
const client = 'https://client.example.com/oauth/metadata';
const callback = 'https://client.example.com/oauth/callback';
const resource = 'https://resource.example.com/mcp';
const script = await build({ stdin: { resolveDir: process.cwd(), contents: `
  import worker, { OAuthState as State } from './worker.mjs';
  const realNow = Date.now;
  const clock = req => { const time = req.headers.get('x-fixture-time'); Date.now = time ? () => Number(time) : realNow; };
  export class OAuthState extends State { fetch(req) { clock(req); return super.fetch(req); } }
  export default { fetch(req, env, ctx) { clock(req); return worker.fetch(req, env, ctx); } };
` }, plugins: [{name:'short-lived-fixture',setup(build) {
  build.onLoad({filter: /(?:worker|lifetime)\.mjs$/}, async args => {
    const {readFile} = await import('node:fs/promises');
    return {contents:(await readFile(args.path,'utf8')).replace('accessTokenTTL: 600','accessTokenTTL: 60').replace('Math.min(600, ttl)','Math.min(60, ttl)'),loader:'js'};
  });
}}], bundle: true, external: ['cloudflare:*'], format: 'esm', write: false });
const values = { OAUTH_AUTHORITY: 'isolated-durable', ISSUER: issuer, RESOURCE: resource, MCP_CLIENT_ID: client, MCP_REDIRECT_URI: callback,
  GITHUB_OPERATOR_ID: '73123', GITHUB_CLIENT_ID: 'fixture', GITHUB_CLIENT_SECRET: 'fixture', INTROSPECTION_SECRET: 'fixture-service-secret' };
const mf = new Miniflare({ workers: [{ config: { name: 'issuer', compatibilityDate: '2026-07-01',
  compatibilityFlags: ['global_fetch_strictly_public'], exports: { OAuthState: {type:'durable-object',storage:'sqlite'} },
  manifest: {mainModule:'worker.mjs',modules:{'worker.mjs':{type:'esm',contents:script.outputFiles[0].text}}},
  env: { ...Object.fromEntries(Object.entries(values).map(([k,v])=>[k,{type:'text',value:v}])),
    OAUTH_STATE: {type:'durable-object',worker:'issuer',exportName:'OAuthState'} },
}, dev: {outboundService:{type:'fetcher',handler:async req=> {
  if(req.url===client) return Response.json({client_id:client,client_name:'Synthetic fixture',redirect_uris:[callback],token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token']});
  if(req.url==='https://github.com/login/oauth/access_token') return Response.json({access_token:'synthetic-upstream-token'});
  if(req.url==='https://api.github.com/user') return Response.json({id:73123,type:'User'});
  throw new Error('Unexpected outbound fixture request');
}}}}] });
const server = createServer(async (req,res)=> {
  try {
    const chunks=[];
    for await (const chunk of req) chunks.push(chunk);
    const reply = await mf.dispatchFetch(issuer+req.url,{method:req.method,headers:req.headers,
      ...(req.method==='GET'||req.method==='HEAD'?{}:{body:Buffer.concat(chunks)}),redirect:'manual'});
    res.writeHead(reply.status,Object.fromEntries(reply.headers));
    res.end(Buffer.from(await reply.arrayBuffer()));
  } catch { res.writeHead(503);res.end(); }
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
console.log('FIXTURE_READY '+server.address().port);
process.on('SIGTERM',async()=>{server.close();await mf.dispose();process.exit(0);});
