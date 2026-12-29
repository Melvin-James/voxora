import mongoose from 'mongoose';
import type { DependencyStatus } from '../../common/types/api.js';
import type { AppLogger } from '../../infrastructure/logger/logger.js';

export async function connectMongoDB(uri: string, logger: AppLogger): Promise<typeof mongoose> {
  mongoose.set('strictQuery', true);
  const connection = await mongoose.connect(uri, {
    serverSelectionTimeoutMS: 5000,
  });
  logger.info({ readyState: connection.connection.readyState }, 'MongoDB connected via Mongoose');
  return connection;
}

export async function disconnectMongoDB(logger: AppLogger): Promise<void> {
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
