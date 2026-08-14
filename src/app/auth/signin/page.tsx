import { signIn } from '@/lib/auth';

// Server actions defined as named functions (rather than inline `"use
// server"` closures directly in JSX) — more robust against the Auth.js v5
// beta / Next.js App Router server-action serialization edge cases than
// inline arrow functions passed as `action` props.
async function signInWithEmail(formData: FormData): Promise<void> {
  'use server';
  await signIn('nodemailer', formData);
}

async function signInWithGoogle(): Promise<void> {
  'use server';
  await signIn('google');
}

export default function SignInPage() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-gray-50 px-4">
      <div className="w-full max-w-sm rounded-xl border border-gray-200 bg-white p-8 shadow-sm">
        <h1 className="mb-6 text-center text-2xl font-semibold text-gray-900">
          Sign in to Reframe
        </h1>

        <form action={signInWithEmail} className="flex flex-col gap-3">
          <label htmlFor="email" className="text-sm font-medium text-gray-700">
            Email address
          </label>
          <input
            id="email"
            type="email"
            name="email"
            required
            placeholder="you@example.com"
            className="rounded-md border border-gray-300 px-3 py-2 text-sm text-gray-900 focus:border-gray-500 focus:outline-none focus:ring-1 focus:ring-gray-500"
          />
          <button
            type="submit"
            className="mt-1 rounded-md bg-gray-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-gray-700"
          >
            Send magic link
          </button>
        </form>

        <div className="my-6 flex items-center gap-2">
          <div className="h-px flex-1 bg-gray-200" />
          <span className="text-xs uppercase text-gray-400">or</span>
          <div className="h-px flex-1 bg-gray-200" />
        </div>

        <form action={signInWithGoogle}>
          <button
            type="submit"
            className="w-full rounded-md border border-gray-300 px-4 py-2 text-sm font-medium text-gray-900 transition hover:bg-gray-50"
          >
            Continue with Google
          </button>
        </form>
      </div>
    </main>
  );
}
