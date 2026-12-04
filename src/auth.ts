/**
 * Constant-time Bearer token verification using Web Crypto SHA-256 + timingSafeEqual.
 */
export async function verifyBearerToken(
  request: Request,
  expectedToken: string | undefined,
): Promise<{ ok: true } | { ok: false; status: 401 | 500; error: string }> {
  if (!expectedToken || expectedToken.length === 0) {
    return {
      ok: false,
      status: 500,
      error: "Server authentication is not configured",
    };
  }

  const authHeader = request.headers.get("Authorization");
  if (!authHeader) {
    return { ok: false, status: 401, error: "Missing Authorization header" };
  }

  const prefix = "Bearer ";
  if (!authHeader.startsWith(prefix)) {
    return { ok: false, status: 401, error: "Invalid Authorization scheme" };
  }

  const providedToken = authHeader.slice(prefix.length).trim();
  if (providedToken.length === 0) {
    return { ok: false, status: 401, error: "Empty Bearer token" };
  }

  const encoder = new TextEncoder();
  const [providedHash, expectedHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(providedToken)),
    crypto.subtle.digest("SHA-256", encoder.encode(expectedToken)),
  ]);

  if (!crypto.subtle.timingSafeEqual(providedHash, expectedHash)) {
    return { ok: false, status: 401, error: "Invalid Bearer token" };
  }

  return { ok: true };
}
