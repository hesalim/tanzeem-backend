"use client";
import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";

export default function AdminLoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setLoading(true);
    try {
      const response = await fetch("/api/admin/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ email, password }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || "Unable to sign in");
      router.replace("/admin");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to sign in");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="admin-login">
      <div className="login-brand"><span className="brand-mark">t.</span><span>tanzeem<span className="brand-dot">.</span></span></div>
      <section className="login-card">
        <div className="eyebrow">PLATFORM CONTROL</div>
        <h1>Welcome back.</h1>
        <p>Sign in to manage Tanzeem businesses and their teams.</p>
        <form onSubmit={submit}>
          <label>Administrator email<input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
          <label>Password<input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
          {error && <div className="form-error" role="alert">{error}</div>}
          <button className="primary-button" disabled={loading}>{loading ? "Signing in…" : "Sign in to admin"}</button>
        </form>
        <div className="login-foot">Private access · Authorized Tanzeem administrators only</div>
      </section>
    </main>
  );
}
