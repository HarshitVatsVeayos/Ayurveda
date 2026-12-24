// Accessible authentication dialog supporting sign-in, account creation, password reset,
// and Escape-key dismissal.
import { useEffect, useRef, type FormEvent } from "react";
import {
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
} from "firebase/auth";
import { Sprout, X } from "lucide-react";
import { auth } from "../firebase";
import { Button } from "./ui";

export default function AuthModal({
  register,
  setRegister,
  error,
  setError,
  busy,
  run,
  setNotice,
  onClose,
}: {
  register: boolean;
  setRegister: (v: boolean) => void;
  error: string;
  setError: (v: string) => void;
  busy: boolean;
  run: (work: () => Promise<void>) => Promise<void>;
  setNotice: (text: string) => void;
  onClose: () => void;
}) {
  const emailRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    emailRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div className="modal-backdrop">
      <section
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-title"
      >
        <button
          className="modal-close icon-button"
          aria-label="Close sign in"
          onClick={onClose}
        >
          <X />
        </button>
        <span className="stat-icon mint">
          <Sprout />
        </span>
        <h2 id="auth-title">
          {register ? "Create your space." : "Welcome back."}
        </h2>
        <p>Save your assessments and continue your wellness journey.</p>
        {error && (
          <div className="alert error" role="alert">
            {error}
          </div>
        )}
        {/* The auth listener handles loading records after either sign-in or registration. */}
        <form
          onSubmit={(e: FormEvent<HTMLFormElement>) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            void run(async () => {
              const action = register
                ? createUserWithEmailAndPassword
                : signInWithEmailAndPassword;
              await action(
                auth!,
                String(f.get("email")),
                String(f.get("password")),
              );
              onClose();
            });
          }}
        >
          <label className="field">
            Email
            <input
              ref={emailRef}
              name="email"
              type="email"
              required
              autoComplete="email"
            />
          </label>
          <label className="field">
            Password
            <input
              name="password"
              type="password"
              minLength={8}
              required
              autoComplete={register ? "new-password" : "current-password"}
            />
          </label>
          <Button type="submit" disabled={busy}>
            {busy
              ? "Please wait…"
              : register
                ? "Create account"
                : "Sign in"}
          </Button>
        </form>
        <button
          className="text-link spaced"
          onClick={() => {
            setRegister(!register);
            setError("");
          }}
        >
          {register
            ? "Already have an account? Sign in"
            : "New here? Create an account"}
        </button>
        <button
          className="text-link spaced"
          onClick={() => {
            const email = window.prompt("Enter your account email");
            if (email)
              void run(async () => {
                await sendPasswordResetEmail(auth!, email);
                setNotice(
                  "If this email has an account, a reset link will be sent.",
                );
                onClose();
              });
          }}
        >
          Reset password
        </button>
      </section>
    </div>
  );
}
