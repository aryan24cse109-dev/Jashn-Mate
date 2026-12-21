import { NextResponse } from "next/server";
import { beginLogin } from "@/lib/cognito-server";

export async function GET(request) {
  try {
    const { searchParams } = request.nextUrl;
    const provider = searchParams.get("provider") ?? "google";
    if (!["google", "managed"].includes(provider)) {
      return NextResponse.redirect(new URL("/login?error=configuration", request.url));
    }
    return NextResponse.redirect(await beginLogin(searchParams.get("next"), provider));
  } catch {
    return NextResponse.redirect(new URL("/login?error=configuration", request.url));
  }
}
