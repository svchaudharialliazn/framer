import { notFound, redirect } from 'next/navigation';

import { auth } from '@/lib/dev-auth';
import { prisma } from '@/lib/db';
import JobStatusClient from '@/app/jobs/[id]/JobStatusClient';

interface JobPageProps {
  params: { id: string };
}

/**
 * Server component wrapper for a single job's result page. The ownership
 * check happens here, server-side, BEFORE anything renders — this mirrors
 * the DA7 uniform-404 principle at the page level: a wrong-owner direct
 * navigation must render identically to a nonexistent job (Next's default
 * 404 via `notFound()`), not a distinct "forbidden" page that would leak
 * whether the job id exists. The client-side polling hook's own 404
 * handling (via GET /api/v1/jobs/[id]) is a defense-in-depth backstop, not
 * the primary guard.
 */
export default async function JobResultPage({ params }: JobPageProps) {
  const session = await auth();
  if (!session?.user?.id) {
    redirect('/auth/signin');
  }

  const job = await prisma.job.findUnique({ where: { id: params.id } });

  if (!job || job.userId !== session.user.id) {
    notFound();
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-8 px-6 py-12">
      <h1 className="text-2xl font-semibold text-gray-900">Analysis result</h1>
      <JobStatusClient jobId={job.id} initialStatus={job.status} />
    </main>
  );
}
