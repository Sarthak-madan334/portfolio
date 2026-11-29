import { NextRequest, NextResponse } from "next/server";
import { buildContentSecurityPolicy, getCspHeaderName } from "@/lib/content-security-policy";

const isDev = process.env.NODE_ENV !== "production";

export function middleware(request: NextRequest) {
  const nonce = btoa(crypto.randomUUID());
  const contentSecurityPolicy = buildContentSecurityPolicy(nonce, isDev);

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", contentSecurityPolicy);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set(getCspHeaderName({
    CSP_ENFORCE: process.env.CSP_ENFORCE,
    CSP_REPORT_ONLY: process.env.CSP_REPORT_ONLY,
    VERCEL_ENV: process.env.VERCEL_ENV,
  }), contentSecurityPolicy);
  return response;
}

export const config = {
  matcher: [
    {
      source: "/((?!api|_next/static|_next/image|favicon.ico|icon.svg|robots.txt|sitemap.xml).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
