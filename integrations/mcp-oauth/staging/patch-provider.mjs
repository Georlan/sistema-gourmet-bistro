// Narrow, version-locked extension until upstream exposes an authenticated
// refresh-response hook. Client authentication, JWT replay checks and all grant
// validation remain in the provider. npm ci applies this without a manual step.
import { readFile, writeFile } from 'node:fs/promises';
const root = new URL('./node_modules/@cloudflare/workers-oauth-provider/', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
if (manifest.version !== '1.4.0') throw new Error('Review the authenticated refresh patch before changing OAuth provider version');
const path = new URL('dist/oauth-provider.js', root);
const original = await readFile(path, 'utf8');
if (!original.includes('KOMA_AUTHENTICATED_REFRESH_PATCH')) {
  const needle = 'async handleRefreshTokenGrant(body, clientInfo, env) {';
  if (original.split(needle).length !== 2) throw new Error('OAuth refresh hook no longer matches pinned source');
  const replacement = `${needle}
    if (this.options.authenticatedRefreshCallback) {
      return this.options.authenticatedRefreshCallback(body, clientInfo, env,
        () => this.handleRefreshTokenGrantCore(body, clientInfo, env));
    }
    return this.handleRefreshTokenGrantCore(body, clientInfo, env);
  }
  async handleRefreshTokenGrantCore(body, clientInfo, env) {`;
  await writeFile(path, original.replace(needle, replacement) + '\nexport const KOMA_AUTHENTICATED_REFRESH_PATCH = 1;\n');
}
