/**
 * Response headers for the Amplify-hosted web app, in Amplify's customHeaders YAML format.
 * Values may contain CDK tokens (API id, CDN domain): JSON strings are valid YAML, and the
 * tokens survive JSON.stringify, so CloudFormation fills them in at deploy time.
 */

export interface CspOrigins {
  /** https://{restApiId}.execute-api.{region}.amazonaws.com */
  apiOrigin: string;
  /** https://cognito-idp.{region}.amazonaws.com (sign-in, sign-up, token refresh) */
  cognitoOrigin: string;
  /** CloudFront domain that serves redacted images. */
  cdnOrigin: string;
  /** Private letters bucket: presigned POST uploads and the presigned original-letter view. */
  lettersOrigin: string;
}

/** Strict CSP: no inline script or style, no third-party origins except the stack's own. */
export function contentSecurityPolicy(o: CspOrigins): string {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "font-src 'self'",
    `img-src 'self' blob: ${o.cdnOrigin} ${o.lettersOrigin}`,
    // The CDN is here too: a service worker that passes image requests through uses fetch().
    `connect-src 'self' ${o.apiOrigin} ${o.cognitoOrigin} ${o.cdnOrigin} ${o.lettersOrigin}`,
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    'upgrade-insecure-requests',
  ].join('; ');
}

export function appSecurityHeaders(o: CspOrigins): string {
  const all: [string, string][] = [
    ['Content-Security-Policy', contentSecurityPolicy(o)],
    ['Strict-Transport-Security', 'max-age=31536000; includeSubDomains'],
    ['X-Content-Type-Options', 'nosniff'],
    ['X-Frame-Options', 'DENY'],
    ['Referrer-Policy', 'strict-origin-when-cross-origin'],
    ['Cross-Origin-Opener-Policy', 'same-origin'],
    ['Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()'],
  ];
  const block = (pattern: string, headers: [string, string][]) =>
    [
      `  - pattern: ${JSON.stringify(pattern)}`,
      '    headers:',
      ...headers.flatMap(([key, value]) => [
        `      - key: ${JSON.stringify(key)}`,
        `        value: ${JSON.stringify(value)}`,
      ]),
    ].join('\n');
  return [
    'customHeaders:',
    block('**', all),
    // Vite puts a content hash in every file name under assets/, so they never change.
    block('assets/**', [['Cache-Control', 'public, max-age=31536000, immutable']]),
    // The browser must always fetch a new service worker, or an update never arrives.
    block('sw.js', [
      ['Cache-Control', 'no-cache'],
      ['Service-Worker-Allowed', '/'],
    ]),
    block('*.webmanifest', [['Content-Type', 'application/manifest+json']]),
    '',
  ].join('\n');
}

/**
 * Amplify rewrite source for the single-page app: paths without an extension, or with an
 * extension not listed here, get index.html so React Router can handle them. Static files
 * (assets, icons, sw.js, the web app manifest) must have their extension listed.
 */
export const SPA_REWRITE_SOURCE =
  '</^[^.]+$|\\.(?!(css|gif|ico|jpg|js|png|txt|svg|woff|woff2|ttf|map|json|webp|webmanifest)$)([^.]+$)/>';
