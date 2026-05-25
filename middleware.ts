import { NextResponse, type NextRequest } from "next/server";

export function middleware(request: NextRequest) {
  const url = request.nextUrl.clone();
  url.pathname = url.pathname.replace(/^\/beta(?:\/|$)/, "/");
  return NextResponse.rewrite(url);
}

export const config = {
  matcher: ["/beta", "/beta/:path*"],
};
