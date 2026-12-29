import { createApi, fetchBaseQuery } from '@reduxjs/toolkit/query/react';
import { env } from '@/app/config/env';
import type { ApiSuccessResponse, HealthStatusData } from '@/types/api';

export const baseApi = createApi({
  reducerPath: 'api',
  baseQuery: fetchBaseQuery({
    baseUrl: env.apiBaseUrl,
    credentials: 'include',
  }),
  tagTypes: ['Health'],
  endpoints: (builder) => ({
    getHealthStatus: builder.query<ApiSuccessResponse<HealthStatusData>, void>({
      query: () => '/health',
      providesTags: ['Health'],
    }),
  }),
});

export const { useGetHealthStatusQuery } = baseApi;
