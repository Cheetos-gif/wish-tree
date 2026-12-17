import { QueryClient } from '@tanstack/react-query';
import { ApiFailure } from '../api/errors';

/** Retries network and server errors twice; a 4xx won't change on retry. */
export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        retry: (count, err) =>
          count < 2 && !(err instanceof ApiFailure && err.status >= 400 && err.status < 500),
      },
      mutations: { retry: false },
    },
  });
}
