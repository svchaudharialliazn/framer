import { Worker } from 'bullmq';
import { connection } from '@/lib/queue';
import { processJob } from './processor';
import { createLogger } from '@/lib/logger';

const logger = createLogger('worker');

/**
 * The `analyze-video` worker process, run via `npm run worker` (see
 * package.json: `tsx src/worker/index.ts`).
 *
 * Reuses the shared `connection` (ioredis instance) exported by
 * `src/lib/queue.ts` rather than opening a second Redis connection, and
 * consumes the exact same `'analyze-video'` queue name that
 * `enqueueVideoJob` produces onto.
 */
/**
 * Boots the `analyze-video` BullMQ worker: registers the processor,
 * completion/failure event logging, and graceful-shutdown signal handlers.
 * Called once at module load — see the bottom of this file.
 */
function startWorker(): Worker {
  const worker = new Worker('analyze-video', processJob, {
    connection,
    concurrency: 2,
  });

  worker.on('completed', (job) => {
    logger.info({ jobId: job.data?.jobId, bullJobId: job.id }, 'Job completed');
  });

  worker.on('failed', (job, err) => {
    const isFinalAttempt = job !== undefined && job.attemptsMade >= (job.opts.attempts ?? 1);

    logger.error(
      {
        jobId: job?.data?.jobId,
        bullJobId: job?.id,
        err,
        attemptsMade: job?.attemptsMade,
        finalAttempt: isFinalAttempt,
      },
      isFinalAttempt
        ? 'Job failed on its final attempt; moving to failed state (no further retries)'
        : 'Job failed; will be retried per queue backoff policy'
    );
  });

  logger.info("Reframe worker started, listening on queue 'analyze-video'");

  async function shutdown(signal: string): Promise<void> {
    logger.info({ signal }, 'Received shutdown signal; closing worker gracefully');
    await worker.close();
    process.exit(0);
  }

  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });

  return worker;
}

startWorker();
