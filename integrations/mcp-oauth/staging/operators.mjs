// Explicit operator authorization and least-privilege profile mapping.
// Always authorize by immutable GitHub numeric user ID, never login handle.
export const VALID_MCP_ROLES = new Set([
  'founder',
  'engineering',
  'support',
  'onboarding',
  'commercial',
  'marketing',
  'automation',
]);

function normalizeTenants(raw) {
  if (raw === undefined || raw === null || raw === '*') return '*';
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 100) {
    throw new Error('Invalid operator allowed_tenants configuration');
  }
  const ids = raw.map(v => Number(v));
  if (ids.some(id => !Number.isSafeInteger(id) || id <= 0)) {
    throw new Error('Invalid operator tenant ID');
  }
  return [...new Set(ids)];
}

export function authorizedOperators(env) {
  if (env.GITHUB_OPERATORS_JSON) {
    const parsed = JSON.parse(env.GITHUB_OPERATORS_JSON);
    if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') {
      throw new Error('Invalid operator registry');
    }
    const entries = Object.entries(parsed);
    if (entries.length < 1 || entries.length > 32) {
      throw new Error('Invalid operator registry size');
    }
    const registry = {};
    for (const [id, spec] of entries) {
      if (!/^[1-9][0-9]{0,19}$/.test(id) || id === '__proto__' || !spec || typeof spec !== 'object' || Array.isArray(spec)) {
        throw new Error('Invalid operator entry');
      }
      const role = String(spec.role || 'founder');
      if (!VALID_MCP_ROLES.has(role)) throw new Error('Invalid operator role');
      const scopes = Array.isArray(spec.scopes) && spec.scopes.length ? spec.scopes : ['mcp:ops:read'];
      if (scopes.some(s => typeof s !== 'string' || !s.trim()) || scopes.length > 16) {
        throw new Error('Invalid operator scopes');
      }
      registry[id] = {
        role,
        scopes: [...new Set(scopes.map(s => s.trim()))],
        allowedTenants: normalizeTenants(spec.allowed_tenants),
      };
    }
    return registry;
  }

  const legacyId = String(env.GITHUB_OPERATOR_ID || '').trim();
  if (!/^[1-9][0-9]{0,19}$/.test(legacyId)) {
    throw new Error('Invalid GITHUB_OPERATOR_ID');
  }
  return {
    [legacyId]: {
      role: 'founder',
      scopes: ['mcp:ops:read'],
      allowedTenants: '*',
    },
  };
}

export function operatorsConfigured(env) {
  return Boolean(env.GITHUB_OPERATORS_JSON || env.GITHUB_OPERATOR_ID);
}

export function operatorProfile(env, userId) {
  const id = String(userId || '').trim();
  if (!id || id === '__proto__') return null;
  const registry = authorizedOperators(env);
  if (!Object.hasOwn(registry, id)) return null;
  return registry[id];
}

export function operatorAllowed(env, userId, requestedScopes) {
  const profile = operatorProfile(env, userId);
  if (!profile) return false;
  if (!requestedScopes) return true;
  const list = Array.isArray(requestedScopes) ? requestedScopes : String(requestedScopes).split(' ').filter(Boolean);
  return list.length > 0 && list.every(scope => profile.scopes.includes(scope));
}
