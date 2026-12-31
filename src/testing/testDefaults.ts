import { InMemoryRateLimiter } from '@/addon/rate-limit/InMemoryRateLimiter'
import { MemoryRecordingStore } from '@/addon/call-recording/MemoryRecordingStore'
import { MemoryUploadStore } from '@/addon/upload/MemoryUploadStore'
import { UploadStore } from '@/feature/upload/UploadStore'
import { RecordingStore } from '@/feature/voice-call/recording/RecordingStore'
import { DependencyContainer } from '@/core/injection'
import { RateLimiter } from '@/core/rate-limit'

/**
 * What a harness container brings so the app's code runs as under the
 * runner: a rate limiter, and stores of uploads and of recordings, in memory and its own for
 * each harness. A test that registers its own (`register`, or on the root container) keeps it.
 */
export function registerTestDefaults(child: DependencyContainer): void {
  if (!child.isRegistered(RateLimiter, true)) {
    child.register(RateLimiter, { useValue: new InMemoryRateLimiter() })
  }
  if (!child.isRegistered(UploadStore, true)) {
    child.register(UploadStore, { useValue: new MemoryUploadStore() })
  }
  if (!child.isRegistered(RecordingStore, true)) {
    child.register(RecordingStore, { useValue: new MemoryRecordingStore() })
  }
}
