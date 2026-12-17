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
    `connect-src 'self' ${o.apiOrigin} ${o.cognitoOrigin} ${o.lettersOrigin}`,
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
    '',
  ].join('\n');
}
