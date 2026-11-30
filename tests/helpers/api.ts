/**
 * Utilidades para las pruebas de integración HTTP contra la API en ejecución.
 * API_URL (por defecto http://localhost:4000). Usuarios demo del seed (prisma/seed.ts).
 */
export const API_URL = process.env.API_URL ?? "http://localhost:4000";
export const DEMO_PASSWORD = process.env.DEMO_PASSWORD ?? "Demo1234!";

export type ApiResponse = { status: number; body: any };

export async function api(path: string, options: { method?: string; token?: string; body?: unknown } = {}): Promise<ApiResponse> {
  const headers: Record<string, string> = { "x-client": "mobile" };
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(API_URL + path, {
    method: options.method ?? "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, body };
}

/** Inicia sesión como cliente móvil y devuelve el token Bearer. */
export async function login(username: string, password = DEMO_PASSWORD): Promise<{ token: string; user: any }> {
  const res = await api("/api/auth/login", { method: "POST", body: { login: username, password } });
  if (res.status !== 200 || !res.body?.data?.token) {
    throw new Error(`Login de ${username} falló: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return { token: res.body.data.token, user: res.body.data.user };
}

/** Comprueba que la API responde antes de ejecutar la suite. */
export async function apiAvailable(): Promise<boolean> {
  try {
    const res = await fetch(API_URL + "/api/health");
    return res.status < 500 || res.status === 503;
  } catch {
    return false;
  }
}
