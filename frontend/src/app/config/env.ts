import { z } from 'zod';

const frontendEnvSchema = z.object({
  VITE_APP_NAME: z.string().trim().min(1).default('Voxora'),
  VITE_API_BASE_URL: z.string().url().default('http://localhost:4000/api/v1'),
  VITE_SOCKET_URL: z.string().url().default('http://localhost:4000'),
});

const parsedEnv = frontendEnvSchema.parse({
  VITE_APP_NAME: import.meta.env.VITE_APP_NAME || undefined,
  VITE_API_BASE_URL: import.meta.env.VITE_API_BASE_URL || undefined,
  VITE_SOCKET_URL: import.meta.env.VITE_SOCKET_URL || undefined,
});

export const env = {
  appName: parsedEnv.VITE_APP_NAME,
  apiBaseUrl: parsedEnv.VITE_API_BASE_URL,
  socketUrl: parsedEnv.VITE_SOCKET_URL,
} as const;
