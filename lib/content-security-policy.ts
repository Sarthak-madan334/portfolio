export type CspEnvironment = {
  CSP_ENFORCE?: string;
  CSP_REPORT_ONLY?: string;
  VERCEL_ENV?: string;
};

export function buildContentSecurityPolicy(nonce: string, isDevelopment: boolean) {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDevelopment ? " 'unsafe-eval' https://va.vercel-scripts.com" : ""}`,
    `style-src 'self' 'nonce-${nonce}'`,
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self'${isDevelopment ? " ws: http: https:" : ""}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self' mailto:",
    "frame-ancestors 'none'",
    "report-uri /api/csp-report",
    ...(!isDevelopment ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
}

export function getCspHeaderName(environment: CspEnvironment) {
  const reportOnly = environment.CSP_ENFORCE !== "true" && (
    environment.CSP_REPORT_ONLY === "true" || environment.VERCEL_ENV === "preview"
  );
  return reportOnly ? "Content-Security-Policy-Report-Only" : "Content-Security-Policy";
}
