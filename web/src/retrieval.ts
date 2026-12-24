import type { LocalVaultPort } from './sqlite'
import { LocalSqliteVecAdapter, QdrantHttpAdapter, probeQdrant, type VectorStorePort } from './vectorStores'
import { EmbeddingApproval, type Citation } from './api'
import { embed, embeddingAccount, externalEmbedding } from './providers'
import { rankCitations } from './localSearch'

export type Fingerprint = {
  provider: 'local' | 'openai'
  model: string
  dimension: number
  endpoint: string
  backend: 'sqlite' | 'qdrant' | 'pgvector'
  store_endpoint?: string
}
export type WorkspaceManifest = {
  count: number
  index_health: 'ready' | 'needs_reindex'
  documents: { name: string; units: number; parse_status: string; scan_pages: number[] }[]
}
export type Retrieval = WorkspaceManifest & {
  quiz_pending?: boolean
  active: Fingerprint
  target: Fingerprint
  version: string
  external: Omit<Fingerprint, 'backend'> | null
  qdrant: string | null
}
export type IndexState = Pick<Retrieval, 'active' | 'target' | 'version' | 'external'>
export type Unit = {
  id: string; document_id: string; page: number; text: string; label: string; figure_hashes: string[]
  point?: { id: string; version: string; values: number[] }
}
type Space = {
  id: string
  session: { index?: IndexState; domain: {pack: string} }
  units: Unit[]
  documents: { id: string; name: string; page_count: number; scan_pages: number[]; excluded_pages: number[] }[]
}

const local: Fingerprint = {
  provider: 'local', model: 'lexical-fnv1a-v1', dimension: 512, endpoint: 'local', backend: 'sqlite',
}

function lexicalHash(text: string) {
  const vector = Array<number>(local.dimension).fill(0)
  for (const word of text.normalize('NFKC').toLowerCase().matchAll(/\p{Script=Han}|[\p{Script=Latin}\d]+|[+%−-]/gu)) {
    let hash = 2166136261
    for (const char of word[0]) hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619)
    vector[(hash >>> 0) % vector.length]++
  }
  return normalize(vector)
}

function normalize(vector: number[]) {
  const length = Math.sqrt(vector.reduce((sum, n) => sum + n*n, 0))
  return length ? vector.map(n => n / length) : vector
}

function eligible(space: Space) {
  const documents = new Map(space.documents.map(doc => [doc.id, doc]))
  return space.units.filter(unit => unit.text.trim() && !documents.get(unit.document_id)!.excluded_pages.includes(unit.page))
}

function state(space: Space) {
  const external = externalEmbedding()
  const index = space.session.index ??= { active: local, target: local, version: crypto.randomUUID(), external: null }
  if (JSON.stringify(index.external) !== JSON.stringify(external)) {
    index.external = external
    index.target = { ...index.target, ...(external ?? local), backend: index.target.backend }
  }
  return index
}

export function inventory(space: Space): WorkspaceManifest {
  const { active, target, version } = state(space)
  const fields = ['provider', 'model', 'endpoint', 'dimension', 'backend', 'store_endpoint'] as const
  const pending = fields.some(key => active[key] !== target[key]) || eligible(space).some(u => u.point?.version !== version)
  return { count: space.documents.length, index_health: pending ? 'needs_reindex' : 'ready',
    documents: space.documents.map(({ name, page_count: units, scan_pages }) => ({
      name, units, scan_pages, parse_status: scan_pages.length === units ? 'scan_empty' : scan_pages.length ? 'partial' : 'ok',
    })) }
}

export function retrieval(space: Space): Retrieval {
  return { ...inventory(space), ...state(space), qdrant: null }
}


export type Approval = { embedding_consent?: EmbeddingApproval['preview'] }
export type Selection = Pick<Fingerprint, 'backend' | 'provider'> & { address?: string; secret?: string }

export async function configure(space: Space, choice: Selection) {
  const index = state(space)
  const embedding = choice.provider === 'local' ? local : index.external
  if (!embedding || !['sqlite','qdrant'].includes(choice.backend)) throw new TypeError('Unavailable provider')
  index.target = { ...embedding, backend: choice.backend }
  if (choice.backend === 'qdrant') index.target.store_endpoint = await probeQdrant(choice.address!, choice.secret!)
  if (!space.units.length && index.active.backend !== 'qdrant') index.active = index.target
}

async function vectors(space: Space, index: Fingerprint, input: string[], approval: Approval) {
  if (index.provider === 'local' && index.backend === 'sqlite') return input.map(lexicalHash)
  const provider = index.backend === 'qdrant' ? index.endpoint + ' · Qdrant ' + index.store_endpoint : index.endpoint
  const account = index.provider === 'openai' ? embeddingAccount() : null
  const preview = { space_id: space.id, provider:account?.name ? account.name + ' · ' + provider : provider,
    model: index.model, passages: input, revision:account?.revision }
  if (JSON.stringify(approval.embedding_consent) !== JSON.stringify(preview)) throw new EmbeddingApproval(preview)
  if (!account) return input.map(lexicalHash)
  return (await embed(index.endpoint, index.model, index.dimension, input, account.revision)).map(normalize)
}

function store(space: Space, index: Fingerprint, version:string): VectorStorePort {
  return index.backend === 'qdrant' ? new QdrantHttpAdapter(index.store_endpoint!, space.id, version) : new LocalSqliteVecAdapter()
}

export async function purgeSlots(db: LocalVaultPort, space: string, deleting = false) {
  // The SQLite pointer chooses the survivor even if a prior write failed or the app closed.
  const obsolete = await db.select<{version:string; endpoint:string}>(`SELECT version, endpoint FROM qdrant_slots
    WHERE space_id=? AND (? OR version IS NOT (SELECT json_extract(session,'$.index.version') FROM spaces WHERE id=?))`,
    [space, Number(deleting), space])
  for (const { version, endpoint } of obsolete) {
    await new QdrantHttpAdapter(endpoint, space, version).purge()
    await db.execute('DELETE FROM qdrant_slots WHERE space_id=? AND version=?', [space,version])
  }
}

export async function purgeDocument(space: Space, document: string) {
  const { active, version } = state(space)
  if (active.backend !== 'qdrant') return
  const qdrant = new QdrantHttpAdapter(active.store_endpoint!, space.id, version)
  const points = space.units.filter(u => u.document_id === document && u.point?.version === version).map(u => u.point!.id)
  if (points.length) await qdrant.purge(points)
}

export async function indexDocument(db: LocalVaultPort, space: Space, approval: Approval, document?: string) {
  const index = state(space)
  const rebuild = document === undefined
  const target = rebuild ? index.target : index.active
  const version = rebuild ? crypto.randomUUID() : index.version
  const units = eligible(space).filter(u => rebuild || (u.document_id === document && !u.point))
  if (units.length) {
    const batch = await vectors(space, target, units.map(unit => unit.text), approval)
    const points = batch.map(values => ({ id: crypto.randomUUID(), version, values }))
    if (target.backend === 'qdrant') await db.execute('INSERT OR IGNORE INTO qdrant_slots VALUES(?,?,?)',
      [space.id, version, target.store_endpoint!])
    await store(space, target, version).publish(points)
    units.forEach((unit, i) => { unit.point = points[i] })
  }
  index.version = version
  index.active = target
}

export async function search(space: Space, query: string, approval: Approval): Promise<Citation[]> {
  if (!query) return []
  const { version, active } = state(space)
  const units = eligible(space)
  if (!units.length) return []
  const points = units.flatMap(u => u.point?.version === version ? [u.point] : [])
  let scores = new Map<string,number>()
  if (points.length && (active.provider === 'local' || active.endpoint === externalEmbedding()?.endpoint)) {
    const [vector] = await vectors(space, active, [query], approval)
    scores = await store(space, active, version).search(points, vector)
  }
  const documents = new Map(space.documents.map(doc => [doc.id, doc.name]))
  const similarities = new Map<Citation,number>()
  const citations = units.map(({ document_id, page, text, label, figure_hashes, point }) => {
    const citation = { document_id, document:documents.get(document_id)!, page, label, figure_hashes,
      page_text:text, passage:text }
    const score = point && scores.get(point.id)
    if (score !== undefined) similarities.set(citation, score)
    return citation
  })
  return rankCitations(query, citations, space.session.domain.pack, similarities)
}
