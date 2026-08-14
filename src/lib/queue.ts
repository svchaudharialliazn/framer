import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import { config } from '@/lib/config';
import { createLogger } from '@/lib/logger';

const logger = createLogger('queue');

/**
 * Shared ioredis connection used by the BullMQ producer (this module) and,
 * later, the BullMQ `Worker` in `src/worker/index.ts`. `maxRetriesPerRequest:
 * null` is required by BullMQ — without it, ioredis gives up retrying
 * blocking commands (e.g. BRPOPLPUSH-style calls under the hood) after its
 * default retry count, which BullMQ's own internals are not designed to
 * tolerate.
 */
export const connection = new IORedis(config.REDIS_URL, {
  maxRetriesPerRequest: null,
});

/**
 * The "analyze-video" queue. Jobs are produced here (via `enqueueVideoJob`)
 * and consumed by a `Worker` constructed separately in `src/worker/index.ts`
 * against the same queue name + connection.
 */
export const videoQueue = new Queue('analyze-video', {
  connection,
  defaultJobOptions: {
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 2000,
    },
    removeOnComplete: {
      age: 3600,
    },
    removeOnFail: {
      age: 86400,
    },
  },
});

/**
 * Enqueues a video analysis job. Uses the caller-supplied `jobId` (the
 * Job row's own database id) as BullMQ's job id too, rather than letting
 * BullMQ generate one — this gives natural idempotency (re-enqueuing the
 * same jobId is a no-op/duplicate-safe) and makes it trivial to correlate a
 * BullMQ job back to the Job row when tracing logs.
 */
export async function enqueueVideoJob(jobId: string): Promise<void> {
  logger.info({ jobId }, 'Enqueueing video analysis job');

  await videoQueue.add('analyze', { jobId }, { jobId });

  logger.info({ jobId }, 'Enqueued video analysis job');
}
