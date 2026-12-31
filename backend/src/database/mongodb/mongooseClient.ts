import mongoose, { type ClientSession } from 'mongoose';
import { ServiceUnavailableError } from '../../common/errors/AppError.js';
import type { DependencyStatus } from '../../common/types/api.js';
import type { AppLogger } from '../../infrastructure/logger/logger.js';

let activeLifecycleLogger: AppLogger | null = null;
let listenersRegistered = false;

function registerConnectionLifecycleListeners(logger: AppLogger): void {
  activeLifecycleLogger = logger;

  if (listenersRegistered) {
    return;
  }

  listenersRegistered = true;

  mongoose.connection.on('connected', () => {
    activeLifecycleLogger?.info(
      { readyState: mongoose.connection.readyState },
      'MongoDB connection established',
    );
  });

  mongoose.connection.on('disconnected', () => {
    activeLifecycleLogger?.warn('MongoDB disconnected');
  });

  mongoose.connection.on('reconnected', () => {
    activeLifecycleLogger?.info(
      { readyState: mongoose.connection.readyState },
      'MongoDB reconnected',
    );
  });

  mongoose.connection.on('error', (error: unknown) => {
    activeLifecycleLogger?.error({ err: error }, 'MongoDB connection error');
  });
}

export async function connectMongoDB(uri: string, logger: AppLogger): Promise<typeof mongoose> {
  mongoose.set('strictQuery', true);
  registerConnectionLifecycleListeners(logger);

  const connection = await mongoose.connect(uri, {
    serverSelectionTimeoutMS: 5000,
    socketTimeoutMS: 45000,
    maxPoolSize: 10,
  });

  return connection;
}

export async function disconnectMongoDB(logger: AppLogger): Promise<void> {
  activeLifecycleLogger = logger;
  if (mongoose.connection.readyState === 0) {
    return;
  }
  await mongoose.disconnect();
  logger.info('MongoDB connection closed');
}

export async function getMongoHealthStatus(isConfigured: boolean): Promise<DependencyStatus> {
  if (!isConfigured) {
    return { status: 'not_configured', detail: 'MONGODB_URI is not configured' };
  }

  if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) {
    return {
      status: 'down',
      detail: `Mongoose readyState is ${mongoose.connection.readyState}`,
    };
  }

  try {
    await mongoose.connection.db.admin().ping();
    return { status: 'up' };
  } catch (error) {
    return {
      status: 'down',
      detail: error instanceof Error ? error.message : 'MongoDB ping failed',
    };
  }
}

export async function runInMongoTransaction<T>(
  work: (session: ClientSession) => Promise<T>,
): Promise<T> {
  if (mongoose.connection.readyState !== 1) {
    throw new ServiceUnavailableError('Database service is temporarily unavailable');
  }

  const session = await mongoose.startSession();
  try {
    let result!: T;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}
