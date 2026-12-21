"use client";
import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { CalendarHeart } from "lucide-react";
import { safeReturn } from "@/lib/auth-return";
import { refreshConnection } from "@/lib/event-session";
import { localDemoEnabled, signIn, signUp } from "@/lib/auth";

function CognitoLogin() {
  const params = useSearchParams();
  const router = useRouter();
  const next = safeReturn(params.get("next"));
  const error = params.get("error");
  const [checking, setChecking] = useState(true);
  const [sessionError, setSessionError] = useState(false);
  const [opening, setOpening] = useState(false);

  useEffect(() => {
    let active = true;
    refreshConnection().then((user) => {
      if (!active) return;
      if (user) router.replace(next);
      else setChecking(false);
    }, () => {
      if (!active) return;
      setSessionError(true);
      setChecking(false);
    });
    const resetOpening = () => setOpening(false);
    window.addEventListener("pageshow", resetOpening);
    return () => { active = false; window.removeEventListener("pageshow", resetOpening); };
  }, [next, router]);

  return (
    <section className="jm-snowy rounded-2xl border border-muted/25 bg-surface p-6 shadow-sm sm:p-8" aria-labelledby="signin-title">
      <CalendarHeart aria-hidden="true" size={28} className="mb-4 text-primary" />
      <h1 id="signin-title" className="text-3xl font-semibold">Plan your next celebration</h1>
      <p className="mt-2 text-sm text-muted">Sign in to find your invitations, plans, and reminders in one place.</p>
      {checking ? <p className="mt-6 text-sm" role="status">Checking your sign-in…</p>
        : opening ? <p className="mt-6 text-sm" role="status">Opening secure sign-in…</p>
          : <div className="grid gap-3"><a className="mt-6 flex min-h-11 items-center justify-center rounded-full bg-primary px-6 py-3 font-medium text-text motion-safe:transition hover:opacity-90"
              href={"/api/session/login?next=" + encodeURIComponent(next)} onClick={() => setOpening(true)}>
              Continue with Google
            </a>
            <a className="flex min-h-11 items-center justify-center rounded-full border border-muted/40 px-6 py-3 font-medium text-text motion-safe:transition hover:opacity-90"
              href={"/api/session/login?provider=managed&next=" + encodeURIComponent(next)} onClick={() => setOpening(true)}>
              Sign in or register with email
            </a></div>}
      {(error || sessionError) && <p role="alert" className="mt-3 text-sm">
        {error ? "Sign-in could not finish. Try again." : "Your existing session could not be checked. Try signing in again."}
      </p>}
    </section>
  );
}

export default function LoginPage() {
  const router = useRouter();
  const [isSignup, setIsSignup] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");

  function submit(e) {
    e.preventDefault();
    const result = isSignup ? signUp(name.trim(), email.trim(), password) : signIn(email.trim(), password);
    if (!result.ok) return setError(result.error);
    router.push("/dashboard");
  }

  const input = "mt-1 w-full rounded-lg border border-muted/40 bg-bg px-3 py-2 text-text";

  return (
    <main className="mx-auto flex min-h-svh w-full max-w-lg flex-col justify-center gap-5 px-5 py-10 sm:px-8">
      <Link href="/" className="w-fit text-xl font-semibold">Jashn-Mate</Link>
      <Suspense fallback={<p role="status">Loading sign-in…</p>}><CognitoLogin /></Suspense>
      {localDemoEnabled && <form onSubmit={submit} className="jm-snowy mt-4 rounded-2xl bg-surface p-6">
        <h1 className="text-2xl font-bold">{isSignup ? "Create your account" : "Sign in"}</h1>
        <p className="mt-1 text-sm text-muted">Demo login for now. Any valid email works.</p>
        {isSignup && (
          <label className="mt-4 block text-sm text-muted">Your name
            <input className={input} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
        )}
        <label className="mt-4 block text-sm text-muted">Email
          <input className={input} type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className="mt-4 block text-sm text-muted">Password
          <input className={input} type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        <p className="mt-3 min-h-5 text-sm text-red-300" role="alert">{error}</p>
        <button className="jm-snowy jm-snow-sm mt-2 w-full rounded-full bg-primary px-6 py-3 font-medium">
          {isSignup ? "Create account" : "Sign in"}
        </button>
        <p className="mt-4 text-sm text-muted">
          {isSignup ? "Already registered?" : "New here?"}{" "}
          <button type="button" className="underline" onClick={() => { setIsSignup(!isSignup); setError(""); }}>
            {isSignup ? "Sign in instead" : "Create an account"}
          </button>
        </p>
      </form>}
    </main>
  );
}