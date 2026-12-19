import { QueryClient } from '@tanstack/react-query'
import { ApiError } from '../services/api'

export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // Reuse recent reads across navigation, without polling or focus bursts.
        staleTime: 30_000,
        gcTime: 5 * 60_000,
        refetchOnWindowFocus: false,
        refetchOnMount: true,
        refetchOnReconnect: true,
        retryOnMount: false,
        retry: (failures, error) => failures < 1 && error instanceof ApiError &&
          (error.kind === 'network' || error.kind === 'unavailable'),
        retryDelay: 1000,
      },
      mutations: { retry: false },
    },
  })
}

// F06 must unmount protected observers first and supply this same controller
// to the outgoing adapter. Clear synchronously before publishing the next scope.
export function clearQueryContext(client: QueryClient, outgoing: AbortController) {
  outgoing.abort()
  client.clear()
}
