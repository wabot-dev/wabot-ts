import { isOptional, isString } from '@/core/validation'

/** Input of the login and consent pages and their actions: `?request=`. */
export class McpTeamRequestDto {
  @isString()
  request!: string
}

/** Input of the join page and its actions: `?token=`. */
export class McpTeamInvitationDto {
  @isString()
  token!: string
}

/** Input of the error page: `?error=`. */
export class McpTeamErrorDto {
  @isOptional()
  @isString()
  error?: string
}
