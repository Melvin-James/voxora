import type { Queue, Worker } from 'bullmq';
import type { AppLogger } from '../../../infrastructure/logger/logger.js';
import { createBullMQQueue, createBullMQWorker } from '../../../infrastructure/queue/bullmq.js';
import type { VoteReconciliationDispatcher, VoteReconciliationJobData } from '../votes.types.js';

export const VOTE_RECONCILIATION_QUEUE_NAME = 'vote-reconciliation';
export const VOTE_RECONCILIATION_JOB_NAME = 'reconcile-poll-results';

export function buildReconciliationJobId(pollId: string, eventSequence: number): string {
  // BullMQ custom jobIds cannot contain ':'.
  return `reconcile-${pollId}-${eventSequence}`;
}

export class BullMQVoteReconciliationDispatcher implements VoteReconciliationDispatcher {
  constructor(private readonly queue: Queue<VoteReconciliationJobData>) {}

  public async enqueueReconciliation(job: VoteReconciliationJobData): Promise<void> {
    await this.queue.add(VOTE_RECONCILIATION_JOB_NAME, job, {
      jobId: buildReconciliationJobId(job.pollId, job.eventSequence),
      attempts: 5,
      backoff: {
        type: 'exponential',
        delay: 500,
      },
      removeOnComplete: { count: 100 },
      removeOnFail: { count: 200 },
    });
  }
}

export function createVoteReconciliationQueue(
  redisUrl: string,
  logger: AppLogger,
): Queue<VoteReconciliationJobData> {
  return createBullMQQueue<VoteReconciliationJobData>(
    VOTE_RECONCILIATION_QUEUE_NAME,
    redisUrl,
    logger,
  );
}

export function createVoteReconciliationWorker(params: {
  redisUrl: string;
  logger: AppLogger;
  processJob: (data: VoteReconciliationJobData) => Promise<void>;
}): Worker<VoteReconciliationJobData, void> {
  return createBullMQWorker<VoteReconciliationJobData, void>(
    VOTE_RECONCILIATION_QUEUE_NAME,
    params.redisUrl,
    async (job) => {
      await params.processJob(job.data);
    },
    params.logger,
    {
      concurrency: 2,
    },
  );
}
