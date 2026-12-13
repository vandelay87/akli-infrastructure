import type { BoardRow, PageStart } from './paper-plane-store'
import { boardPage, entryIdsOf, playerIdOfEntry, rankOf } from './paper-plane-store'

/**
 * Reading the leaderboard a page at a time. Callers pass an opaque cursor
 * and get back public entries and the next cursor; how cursors map onto
 * the by-distance index, and how ranks follow ties across pages, stays here.
 */

const PAGE_SIZE = 10

/** Entry IDs are `crypto.randomUUID()` values minted by the store. */
const ENTRY_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isEntryId(value: unknown): value is string {
  return typeof value === 'string' && ENTRY_ID.test(value)
}

/** The fields any reader may see. The raw design and throw stay on the server. */
export function publicFields({ displayName, distance, silhouette }: BoardRow) {
  return { displayName, distance, silhouette }
}

export interface LeaderboardPage {
  entries: ({ entryId: string; rank: number } & ReturnType<typeof publicFields>)[]
  /** Present only when another page follows. */
  nextCursor?: string
}

interface Cursor {
  /** The distance of the last entry on the previous page. */
  d: number
  /** The entry ID of the last entry on the previous page. */
  e: string
}

function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url')
}

function decodeCursor(raw: string): Cursor | undefined {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString())
    if (typeof parsed !== 'object' || parsed === null) return undefined
    const { d, e } = parsed as Record<string, unknown>
    if (typeof d !== 'number' || !isEntryId(e)) return undefined
    return { d, e }
  } catch {
    return undefined
  }
}

/** Where the page a cursor names starts, or undefined when it is malformed or its entry has gone. */
async function pageStartOf(raw: string): Promise<PageStart | undefined> {
  const cursor = decodeCursor(raw)
  if (!cursor) return undefined
  const playerId = await playerIdOfEntry(cursor.e)
  return playerId ? { playerId, distance: cursor.d } : undefined
}

/**
 * Ranks for a page of rows in distance order. Rank is 1 plus the number of
 * entries strictly further, so ties share a rank. The first distance on the
 * page may have ties on earlier pages, so it and the next distance are
 * counted; every later distance starts within this page and follows from
 * where it sits.
 */
async function ranksOf(rows: BoardRow[]): Promise<number[]> {
  const ranks: number[] = []
  let anchor: { index: number; rank: number } | undefined
  for (const [index, row] of rows.entries()) {
    if (index > 0 && row.distance === rows[index - 1].distance) {
      ranks.push(ranks[index - 1])
    } else if (index === 0) {
      ranks.push(await rankOf(row.distance))
    } else if (!anchor) {
      anchor = { index, rank: await rankOf(row.distance) }
      ranks.push(anchor.rank)
    } else {
      ranks.push(anchor.rank + index - anchor.index)
    }
  }
  return ranks
}

/**
 * The page of the leaderboard that `cursor` names, or the top page without
 * one. Returns undefined for a cursor that is malformed or whose entry has
 * gone, so the reader can start again from the top.
 */
export async function leaderboardPage(cursor?: string): Promise<LeaderboardPage | undefined> {
  let after: PageStart | undefined
  if (cursor !== undefined) {
    after = await pageStartOf(cursor)
    if (!after) return undefined
  }

  // One extra row says whether another page follows.
  const rows = await boardPage(PAGE_SIZE + 1, after)
  // The by-distance index cannot project entry IDs without being rebuilt,
  // so they come from the table. Rows whose entry went meanwhile drop out.
  const entryIds = await entryIdsOf(rows.slice(0, PAGE_SIZE).map((row) => row.playerId))
  const page = rows
    .slice(0, PAGE_SIZE)
    .flatMap((row) => {
      const entryId = entryIds.get(row.playerId)
      return entryId ? [{ row, entryId }] : []
    })
  const ranks = await ranksOf(page.map(({ row }) => row))
  const last = page[page.length - 1]

  return {
    entries: page.map(({ row, entryId }, index) => ({ entryId, rank: ranks[index], ...publicFields(row) })),
    ...(rows.length > PAGE_SIZE && last ? { nextCursor: encodeCursor({ d: last.row.distance, e: last.entryId }) } : {}),
  }
}
