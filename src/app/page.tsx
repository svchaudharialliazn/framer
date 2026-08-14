import Link from 'next/link';

export default function HomePage() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 px-6 text-center">
      <h1 className="text-4xl font-bold tracking-tight">Reframe</h1>
      <p className="max-w-md text-base text-gray-600">
        Upload a short screen-recording of a website and get back an
        AI-generated build prompt, structured study notes, and a list of
        detected tech and visual effects.
      </p>
      <Link
        href="/dashboard"
        className="mt-2 rounded-md bg-black px-4 py-2 text-sm font-medium text-white hover:bg-gray-800"
      >
        Go to dashboard
      </Link>
    </main>
  );
}
