import { InMemoryRateLimiter } from '@/addon/rate-limit/InMemoryRateLimiter'
import { DependencyContainer } from '@/core/injection'
import { RateLimiter } from '@/core/rate-limit'

/**
 * What a harness container brings so the app's code runs as under the
 * runner: a rate limiter in memory, its own for each harness. A test that
 * registers its own (`register`, or on the root container) keeps it.
 */
export function registerTestDefaults(child: DependencyContainer): void {
  if (!child.isRegistered(RateLimiter, true)) {
    child.register(RateLimiter, { useValue: new InMemoryRateLimiter() })
  }
}
