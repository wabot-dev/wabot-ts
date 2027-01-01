// Needs DATABASE_URL.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { after, before, describe } from 'node:test'

import { Entity, IEntityData } from '@/core/entity'
import { container } from '@/core/injection'
import { CrudRepository } from '@/core/repository'
import {
  IPage,
  IPageOptions,
  query,
  repository,
  RepositoryAdapterRegistry,
} from '@/feature/repository'
import { Pool } from 'pg'
import { PgRepositoryAdapter } from '.'

interface IVisitData extends IEntityData {
  day: string
  hour: number
}
class Visit extends Entity<IVisitData> {
  get when() {
    return `${this.data.day} ${this.data.hour}`
  }
}

@repository({ table: `visit_${randomUUID().slice(0, 8)}`, constructor: Visit })
class VisitRepository extends CrudRepository<Visit> {
  @query() declare findByDayGteOrderByDayAsc: (day: string) => Promise<Visit[]>
  @query() declare findByDayGteAndDayLt: (from: string, to: string) => Promise<Visit[]>
  @query() declare countByHourGt: (hour: number) => Promise<number>
  @query() declare findByHourOrHour: (
    hour: number,
    other: number,
    page: IPageOptions,
  ) => Promise<IPage<Visit>>
}

const url = process.env.DATABASE_URL

describe('ranges on JSON fields', { skip: !url && 'DATABASE_URL is not set' }, () => {
  let pool: Pool
  let visits: VisitRepository

  before(async () => {
    pool = new Pool({ connectionString: url })
    container.resolve(RepositoryAdapterRegistry).setDefault(new PgRepositoryAdapter(pool))
    visits = container.resolve(VisitRepository)
    await visits.create(new Visit({ day: '2026-12-31', hour: 9 }))
    await visits.create(new Visit({ day: '2027-01-05', hour: 10 }))
    await visits.create(new Visit({ day: '2027-02-01', hour: 8 }))
  })
  after(() => pool.end())

  test('days are compared as text', async () => {
    const next = await visits.findByDayGteOrderByDayAsc('2027-01-01')
    assert.deepEqual(
      next.map((visit) => visit.when),
      ['2027-01-05 10', '2027-02-01 8'],
    )
    assert.equal((await visits.findByDayGteAndDayLt('2027-01-01', '2027-02-01')).length, 1)
  })

  test('numbers are compared as numbers: 10 is more than 9', async () => {
    assert.equal(await visits.countByHourGt(9), 1)
  })

  test('the pages of a query with Or do not repeat', async () => {
    const seen: string[] = []
    let cursor: string | undefined
    do {
      const page = await visits.findByHourOrHour(8, 9, { limit: 1, cursor })
      seen.push(...page.items.map((visit) => visit.when))
      cursor = page.nextCursor
    } while (cursor && seen.length < 5)
    assert.deepEqual(seen.sort(), ['2026-12-31 9', '2027-02-01 8'])
  })
})
