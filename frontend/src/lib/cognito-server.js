import { randomBytes, createHash } from "node:crypto";
import { cookies } from "next/headers";
import { getIronSession } from "iron-session";
import { safeReturn } from "./auth-return";

const accessLifetime = 8 * 60 * 60;

export function authConfig() {
  const domain = process.env.NEXT_PUBLIC_COGNITO_DOMAIN;
  const clientId = process.env.NEXT_PUBLIC_COGNITO_CLIENT_ID;
  const password = process.env.SESSION_SECRET;
  const frontend = process.env.APP_ORIGIN;
  if (!domain || !clientId || !password || password.length < 32 || !frontend) throw new Error("Auth configuration is incomplete.");
  const cognito = new URL(domain);
  const origin = new URL(frontend);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname);
  if (cognito.protocol !== "https:" || (origin.protocol !== "https:" && !(local && origin.protocol === "http:"))
    || origin.username || origin.password || cognito.username || cognito.password) throw new Error("Invalid authentication origins.");
  return { cognito, clientId, password, origin, callback: new URL("/api/session/callback", origin).href };
}


async function session(name, ttl = accessLifetime) {
  const { password, origin } = authConfig();
  const secure = origin.protocol === "https:";
  return getIronSession(await cookies(), {
    cookieName: (secure ? "__Host-" : "") + "jashn-" + name,
    password,
    ttl,
    cookieOptions: { secure, httpOnly: true, sameSite: "lax", path: "/" },
  });
}

export const accessSession = () => session("access");
const refreshSession = () => session("refresh");
const pendingSession = () => session("oauth", 600);

async function cognitoRequest(path, options) {
  return fetch(new URL(path, authConfig().cognito), {
    ...options, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8000),
  });
}

async function tokenRequest(values) {
  const response = await cognitoRequest("/oauth2/token", {
    method: "POST", body: new URLSearchParams({ client_id: authConfig().clientId, ...values }),
  });
  if (response.status === 400 || response.status === 401) return null;
  if (!response.ok) throw new Error("Cognito token endpoint is unavailable.");
  const tokens = await response.json();
  if (typeof tokens.access_token !== "string" || !Number.isFinite(tokens.expires_in) || tokens.expires_in <= 0) {
    throw new Error("Invalid Cognito token response.");
  }
  return tokens;
}

export async function beginLogin(returnTo, provider = "google") {
  const pending = await pendingSession();
  pending.state = randomBytes(32).toString("base64url");
  pending.verifier = randomBytes(32).toString("base64url");
  pending.returnTo = safeReturn(returnTo);
  await pending.save();
  const { cognito, clientId, callback } = authConfig();
  const url = new URL("/oauth2/authorize", cognito);
  url.search = new URLSearchParams({
    client_id: clientId, response_type: "code", redirect_uri: callback,
    ...(provider === "google" && { identity_provider: "Google" }),
    scope: "openid email profile", state: pending.state, code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(pending.verifier).digest("base64url"),
  });
  return url;
}

async function storeTokens(tokens, user, previousRefresh, deadline) {
  const refreshToken = tokens.refresh_token || previousRefresh;
  if (!refreshToken) throw new Error("Cognito did not issue a refresh token.");
  const refresh = await refreshSession();
  refresh.token = refreshToken;
  refresh.deadline = deadline;
  await refresh.save();
  const access = await accessSession();
  access.token = tokens.access_token;
  access.expiresAt = Math.min(Date.now() + tokens.expires_in * 1000, deadline);
  access.user = user;
  await access.save();
  return access;
}

export async function finishLogin(params) {
  const pending = await pendingSession();
  const { verifier, state, returnTo } = pending;
  pending.destroy();
  const code = params.get("code");
  if (!state || !verifier || params.get("state") !== state || !code) throw new Error("Invalid sign-in attempt.");
  const tokens = await tokenRequest({
    grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: authConfig().callback,
  });
  if (!tokens) throw new Error("Cognito rejected the authorization code.");
  const profile = await cognitoRequest("/oauth2/userInfo", { headers: { Authorization: "Bearer " + tokens.access_token } });
  if (!profile.ok) throw new Error("Cognito profile could not be loaded.");
  const { sub, email, name } = await profile.json();
  if (typeof sub !== "string" || typeof email !== "string") throw new Error("Cognito profile is incomplete.");
  await storeTokens(tokens, { sub, email, name: typeof name === "string" ? name : "" }, null, Date.now() + accessLifetime * 1000);
  return safeReturn(returnTo);
}

export async function refreshAccessSession() {
  const access = await accessSession();
  if (access.user && access.expiresAt > Date.now() + 30_000) return access;
  const refresh = await refreshSession();
  if (!access.user || !refresh.token || refresh.deadline <= Date.now()) return null;
  const tokens = await tokenRequest({ grant_type: "refresh_token", refresh_token: refresh.token });
  if (!tokens) {
    refresh.destroy();
    access.destroy();
    return null;
  }
  return storeTokens(tokens, access.user, refresh.token, refresh.deadline);
}

export async function logout() {
  const refresh = await refreshSession();
  const token = refresh.token;
  refresh.destroy();
  (await accessSession()).destroy();
  (await pendingSession()).destroy();
  const { cognito, clientId, origin } = authConfig();
  if (token) {
    try {
      const response = await cognitoRequest("/oauth2/revoke", {
        method: "POST", body: new URLSearchParams({ token, client_id: clientId }),
      });
      if (!response.ok) console.warn("Cognito refresh-token revocation failed.");
    } catch {
      console.warn("Cognito refresh-token revocation was unavailable.");
    }
  }
  const url = new URL("/logout", cognito);
  url.search = new URLSearchParams({ client_id: clientId, logout_uri: new URL("/", origin).href });
  return url.href;
}
