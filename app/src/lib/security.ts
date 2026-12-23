/**
 * Response headers for every page the Worker renders (spec 8, threat row 29).
 * Static files get theirs from public/_headers.
 */

/** A fresh nonce for one response: 16 random bytes, base64. */
export function createNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Inputs of {@link contentSecurityPolicy}. */
export type CspOptions = {
  /** The response's nonce; inline scripts and styles must carry it. */
  nonce: string;
  /** Origins the page may connect to besides its own: the RPC endpoint. */
  connect: readonly string[];
  /**
   * The Vite dev server: allows its HMR socket and the styles it injects without
   * a nonce. Never set in a build.
   */
  dev?: boolean;
};

/**
 * The content security policy. Scripts come only from the app's origin, and
 * inline scripts only with the nonce. Styles likewise: no inline style
 * attributes in server-rendered markup. Connections go only to the app's
 * origin and the RPC endpoint. The page cannot be framed.
 */
export function contentSecurityPolicy({ nonce, connect, dev = false }: CspOptions): string {
  const n = `'nonce-${nonce}'`;
  const directives: Array<[string, string[]]> = [
    ["default-src", ["'self'"]],
    ["script-src", ["'self'", n]],
    ["style-src", dev ? ["'self'", "'unsafe-inline'"] : ["'self'", n]],
    ["img-src", ["'self'", "data:"]],
    ["font-src", ["'self'"]],
    ["connect-src", ["'self'", ...connect, ...(dev ? ["ws:", "wss:"] : [])]],
    ["worker-src", ["'self'"]],
    ["manifest-src", ["'self'"]],
    ["frame-src", ["'none'"]],
    ["frame-ancestors", ["'none'"]],
    ["object-src", ["'none'"]],
    ["base-uri", ["'self'"]],
    ["form-action", ["'self'"]],
  ];
  return directives.map(([name, values]) => `${name} ${values.join(" ")}`).join("; ");
}

/** Browser features the app never uses, switched off. */
export const PERMISSIONS_POLICY = [
  "accelerometer=()",
  "autoplay=()",
  "bluetooth=()",
  "camera=()",
  "display-capture=()",
  "geolocation=()",
  "gyroscope=()",
  "hid=()",
  "magnetometer=()",
  "microphone=()",
  "midi=()",
  "payment=()",
  "serial=()",
  "usb=()",
  "xr-spatial-tracking=()",
].join(", ");

/** All security headers of a rendered page, for one response's nonce. */
export function pageSecurityHeaders(options: CspOptions): Record<string, string> {
  return {
    "Content-Security-Policy": contentSecurityPolicy(options),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": PERMISSIONS_POLICY,
    "X-Frame-Options": "DENY",
    "Cross-Origin-Opener-Policy": "same-origin-allow-popups",
  };
}
