// collect-sync/quotes.ts — the lines of a quote, copied into our own tables, so that it can be picked and printed while Rivhit is down.
//
// Reading and storing are the ones of the quotes function (fetchDetails), so a copy is the same whoever made it, and what
// somebody marked while picking keeps its place. Only the question goes through the reader of this function, which cannot write.

import { type Deps, fetchDetails, type RivhitDetails } from '../quotes/engine.ts'
import type { Reader } from './reader.ts'

const QUOTE = 6
export type Copied = 'ok' | 'down' | string

export function quoteCopier(read: Reader, storeDetails: (number: number, details: RivhitDetails, hash: string) => Promise<{ dropped_marks: unknown[] }>) {
  return async (number: number): Promise<Copied> => {
    let said: Copied = 'SHAPE:Document.Details'
    const rivhit = {
      documentDetails: async (n: number) => {
        const r = await read('Document.Details', { document_type: QUOTE, document_number: n })
        if (r.kind !== 'ok') said = r.kind === 'unsure' || (r.kind === 'refused' && r.sick) ? 'down' : r.kind === 'refused' ? `REFUSED:${r.code}` : 'REFUSED'
        return r
      },
      // "Is it gone?" costs another question, and the answer changes nothing here: it is tried again tomorrow.
      documentList: () => Promise.resolve({ kind: 'unsure', why: 'not_sent', message: '' }),
    }
    const r = await fetchDetails({ rivhit, db: { storeDetails } } as unknown as Deps, number)
    return r.ok ? 'ok' : said
  }
}
