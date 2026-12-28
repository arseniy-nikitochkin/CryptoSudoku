import { createMiddleware, createStart } from "@tanstack/react-start";
import { RPC_ORIGINS } from "./config.ts";
import { createNonce, pageSecurityHeaders } from "./lib/security.ts";

/**
 * Every response the Worker renders gets a fresh nonce and the security headers.
 * The nonce reaches the router through the request context (src/router.tsx),
 * which puts it on every inline script it renders.
 */
const securityHeaders = createMiddleware().server(async ({ next, handlerType }) => {
  // The Worker serves pages and files only. It exposes no server functions (spec 8).
  if (handlerType === "serverFn") return new Response(null, { status: 404 });

  const cspNonce = createNonce();
  const result = await next({ context: { cspNonce } });
  const headers = pageSecurityHeaders({
    nonce: cspNonce,
    connect: RPC_ORIGINS,
    dev: import.meta.env.DEV,
  });
  for (const [name, value] of Object.entries(headers)) result.response.headers.set(name, value);
  return result;
});

export const startInstance = createStart(() => ({
  requestMiddleware: [securityHeaders],
}));
