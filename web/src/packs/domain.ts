import { parse } from 'yaml'

type Label = [string, string]
export type View = {
  title: Label; subject: string; mode: 'coverage' | 'steps' | 'sense' | 'claim' | 'timed' | 'markup'
  modules?: [string, string, number][]; rubric: Label[]
}
export type Drill = { id: string; answer: string; marked: number[]; seconds: number; attempt: number }
export type Domain = { pack: string; preset: string; skills: string[] }
type Pack = {
  name: Label; skills: string[]; conventions: Record<string, Label>
  courses: {id: string; title: Label; topics: string[]}[]; views: View[]
}

const guides = import.meta.glob<string>('./*/*/SKILL.md', { eager:true, query:'?raw', import:'default' })
const manifests = import.meta.glob<Pack>('./*/pack.json', { eager:true, import:'default' })
export const packs = new Map(Object.entries(manifests).map(([path, pack]) => {
  const id = path.split('/')[1]
  const skills = pack.skills.map(name => guides['./' + id + '/' + name + '/SKILL.md'])
  return [id, {...pack, skills}]
}))

export function skill(raw: string) {
  const match = /^---\n([\s\S]+?)\n---\n([\s\S]+)$/.exec(raw.replaceAll('\r\n', '\n').trim())
  if (!match || raw.length > 32000) throw new Error('Invalid SKILL.md')
  const header = parse(match[1], { schema: 'failsafe', maxAliasCount: 0 })
  if (typeof header?.name !== 'string' || header.name.length > 64 || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(header.name) ||
    typeof header.description !== 'string' || !header.description.trim() || header.description.trim().length > 1024)
    throw new Error('Invalid SKILL.md header')
  return { name: header.name as string, body: match[2].trim() }
}

export function playbook(domain: Domain, task: string) {
  const pack = packs.get(domain.pack)
  if (!pack && domain.pack !== '' || !Array.isArray(domain.skills) || domain.skills.length > 8 ||
    (domain.preset !== '' && (!pack || !Object.hasOwn(pack.conventions, domain.preset))))
    throw new Error('Invalid domain pack')
  const entries = [...(pack ? pack.skills : []), ...domain.skills].map(skill)
  if (!entries.length) return ''
  if (new Set(entries.map(entry => entry.name)).size !== entries.length) throw new Error('Duplicate SKILL.md')
  const rules = entries.sort((a,b) => a.name < b.name ? -1 : 1).map(({name, body}) => name + '\n' + body)
  if (domain.preset) rules.push(pack!.conventions[domain.preset][0])
  return '\nSKILL.md · ' + task + '\n' + rules.join('\n') + '\n'
}
