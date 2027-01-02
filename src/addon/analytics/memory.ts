/** As `@>` of Postgres, for what is filtered by: each given value is there. */
export function contains(data: unknown, like: unknown): boolean {
  if (typeof like !== 'object' || like === null) return data === like
  if (typeof data !== 'object' || data === null) return false
  return Object.entries(like).every(
    ([name, value]) => value === undefined || contains((data as any)[name], value),
  )
}

export function groupBy<T>(items: T[], key: (item: T) => string): T[][] {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const group = groups.get(key(item))
    if (group) group.push(item)
    else groups.set(key(item), [item])
  }
  return [...groups.values()]
}
