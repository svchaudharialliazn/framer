import Link from 'next/link';
import { redirect } from 'next/navigation';

import { auth } from '@/lib/dev-auth';
import { prisma } from '@/lib/db';
import UploadForm from '@/components/UploadForm';
import { FeatureStubs } from '@/components/FeatureStubs';

const STATUS_BADGE_STYLES: Record<string, string> = {
  queued: 'bg-gray-100 text-gray-700',
  processing: 'bg-blue-100 text-blue-700',
  done: 'bg-green-100 text-green-700',
  failed: 'bg-red-100 text-red-700',
};

function StatusBadge({ status }: { status: string }) {
  const style = STATUS_BADGE_STYLES[status] ?? 'bg-gray-100 text-gray-700';
  return (
    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${style}`}>{status}</span>
  );
}

export default async function DashboardPage() {
  const session = await auth();
  if (!session?.user?.id) {
    redirect('/auth/signin');
  }

  const userId = session.user.id;

  const [user, jobs] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { monthlyCredits: true },
    }),
    prisma.job.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 10,
    }),
  ]);

  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-8 px-6 py-12">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold text-gray-900">Dashboard</h1>
        <span className="text-sm font-medium text-gray-600">
          Credits remaining: {user?.monthlyCredits ?? 0}
        </span>
      </div>

      <UploadForm />

      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-gray-500">
          Recent jobs
        </h2>

        {jobs.length === 0 ? (
          <p className="text-sm text-gray-400">No uploads yet.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {jobs.map((job) => (
              <li key={job.id}>
                <Link
                  href={`/jobs/${job.id}`}
                  className="flex items-center justify-between rounded-lg border border-gray-200 bg-white px-4 py-3 transition hover:border-gray-300 hover:bg-gray-50"
                >
                  <span className="text-sm text-gray-700">
                    {job.createdAt.toLocaleString()}
                  </span>
                  <StatusBadge status={job.status} />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <FeatureStubs />
    </main>
  );
}
