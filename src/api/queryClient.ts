import { QueryClient } from '@tanstack/react-query';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000, // Serve cached API responses immediately for 30s
      gcTime: 5 * 60_000, // Keep inactive query data warm in memory for 5 minutes
      retry: 2,
      refetchOnWindowFocus: false,
    },
  },
});

export const queryKeys = {
  overview: ['military-fit', 'overview'] as const,
  trainees: ['military-fit', 'trainees'] as const,
  traineeDetail: (id: string) => ['military-fit', 'trainee-detail', id] as const,
  assessments: (traineeId?: string) =>
    ['military-fit', 'assessments', traineeId ?? 'all'] as const,
  mlInsights: (k?: number) => ['military-fit', 'ml-insights', k ?? 'default'] as const,
  exerciseSessions: ['military-fit', 'exercise-sessions'] as const,
  recommendations: ['military-fit', 'recommendations'] as const,
  reportChannels: ['military-fit', 'report-channels'] as const,
};

export async function invalidateAllMilitaryFitQueries(): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: ['military-fit'] });
}
