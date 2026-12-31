import { CrudRepository } from '@/core/repository'
import { queryExtension, repository } from '@/feature/repository'
import { CallRecording } from './CallRecording'
import { ICallRecordingQueries } from './ICallRecordingQueries'

/** The recorded calls, without their audio. To list, play or delete them use `CallRecordings`. */
@repository({ schema: 'wabot', table: 'call_recording', constructor: CallRecording })
export class CallRecordingRepository extends CrudRepository<CallRecording, ICallRecordingQueries> {
  @queryExtension() declare search: ICallRecordingQueries['search']
  @queryExtension() declare findExpired: ICallRecordingQueries['findExpired']
}
