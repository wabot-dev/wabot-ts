import { createHmac, randomBytes } from 'node:crypto'

import { singleton } from '@/core/injection'
import { AnalyticsSalt, AnalyticsSaltRepository } from './stored/AnalyticsSalt'

/**
 * Tells the visitors of a day apart with nothing stored in their browsers: from
 * the address and the name of the browser, mixed with a secret that only lives
 * that day. Two phones of the same network can have the same one.
 */
@singleton()
export class VisitorPrints {
  private salts = new Map<string, Promise<string>>()

  constructor(private repository: AnalyticsSaltRepository) {}

  async of(looks: string, day: string): Promise<string> {
    return createHmac('sha256', await this.saltOf(day))
      .update(looks)
      .digest('base64url')
      .slice(0, 22)
  }

  private saltOf(day: string): Promise<string> {
    let salt = this.salts.get(day)
    if (!salt) {
      this.salts.clear()
      this.salts.set(day, (salt = this.load(day)))
      salt.catch(() => this.salts.delete(day))
    }
    return salt
  }

  private async load(day: string): Promise<string> {
    const found = await this.repository.find(day)
    if (found) return found.value
    const created = new AnalyticsSalt({ day, value: randomBytes(32).toString('base64url') })
    try {
      await this.repository.create(created)
    } catch (error) {
      // Another process was first.
      const other = await this.repository.find(day)
      if (!other) throw error
      return other.value
    }
    for (const old of await this.repository.findAll()) {
      if (old.day < day) await this.repository.delete(old)
    }
    return created.value
  }
}
