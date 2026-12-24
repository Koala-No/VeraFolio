import { expect, test } from '@playwright/test'

test('a linked Markdown answer revision keeps the old attempt separate', async ({page}) => {
  await page.goto('/')
  const versions = await page.evaluate(async () => {
    const {localRequest:run} = await import('../src/localVault.ts')
    const {id} = await run<{id:string}>('', 'POST', {subject:'阅读',chapter:'题库'})
    const root = '/' + id
    async function update(answer:string) {
      const text = '---\ndoc_type: 题目\n---\n## 题目\n循环队列能存多少个元素？\n## 选项\nA. 3  B. 4  C. 5  D. 6\n## 参考答案\n'+answer
      const file = new File([text], 'q001.md')
      const digest = await crypto.subtle.digest('SHA-256',await file.arrayBuffer())
      const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,'0')).join('')
      const {changes} = await run<{changes:object[]}>(root+'/folder','POST',{entries:[{path:'DS/q001.md',hash}]})
      const doc = await run<{id:string}>(root+'/documents/stream','POST',{file,link:changes[0],stage:async()=>{}})
      const quiz = await run<import('../src/api').Workbench>(root,'PATCH',{study_mode:'direct_test'})
      return {doc:doc.id,q:quiz.questions[0],draft:quiz.draft}
    }
    const before = await update('A')
    await run(root+'/submissions','POST',{...before.draft,sheet:'A',confirm_submission:true})
    const after = await update('B')
    const archive = await run<import('../src/syncVault').Archive>('/sync','GET')
    return {before,after,history:archive.events.filter(e=>e.space_id===id && e.entity_kind==='attempts').map(e=>e.payload)}
  })
  expect(versions.after.doc).toBe(versions.before.doc)
  expect(versions.after.q.id).not.toBe(versions.before.q.id)
  expect(versions.after.q.previous_attempts).toBe(0)
  expect(versions.history).toMatchObject([{question_id:versions.before.q.id,choice:'A'}])
})

test('TXT imports decode UTF-16 and GB18030, refusing binary files without adding a document', async ({page}) => {
  await page.goto('/')
  const result = await page.evaluate(async () => {
    const {localRequest:run} = await import('../src/localVault.ts')
    const {id} = await run<{id:string}>('', 'POST', {subject:'阅读',chapter:'文本'})
    const docs = '/' + id + '/documents'
    const upload = (name:string, bytes:number[]) => run<{id:string}>(docs + '/stream','POST',{
      file:new File([new Uint8Array(bytes)],name),stage:async () => {},
    })
    const pages = []
    for (const [name, data] of [['wide.TXT',[255,254,45,78,135,101]], ['plain.txt',[214,208,206,196]]] as const) {
      const doc = await upload(name,[...data])
      const source = await run<{page_text:string}>(docs + '/' + doc.id + '/pages/1','GET')
      pages.push(source.page_text)
    }
    const failed = await upload('binary.txt',[0,2,1,69]).then(() => false, error => error.message.includes('TXT'))
    return {pages,failed,count:(await run<unknown[]>(docs,'GET')).length}
  })
  expect(result).toEqual({pages:['中文','中文'],failed:true,count:2})
})

test('refreshing and deleting a linked file both preserve a shared figure in the same space', async ({page}) => {
  await page.goto('/')
  const {original,afterRefresh,afterDelete} = await page.evaluate(async module => {
    const {localRequest:run} = await import(module)
    const {id} = await run('','POST',{subject:'Art',chapter:'Color'})
    const docs = '/'+id+'/documents'
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')!
    const original = canvas.toDataURL()
    const file = async () => new File([await (await fetch(canvas.toDataURL())).blob()],'color.png')
    const shared = await run(docs+'/stream','POST',{file:await file(),stage:async()=>{}})
    const figure = docs+'/'+shared.id+'/pages/1/figures/'+shared.figure_hashes[0][0]
    async function refresh() {
      const image = await file()
      const bytes = await crypto.subtle.digest('SHA-256',await image.arrayBuffer())
      const hash = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2,'0')).join('')
      const {changes} = await run('/'+id+'/folder','POST',{entries:[{path:image.name,hash}]})
      return run(docs+'/stream','POST',{file:image,link:changes[0],stage:async()=>{}})
    }
    await refresh()
    ctx.fillRect(0,0,10,10)
    await refresh()
    const afterRefresh = await run(figure,'GET')
    ctx.clearRect(0,0,10,10)
    const linked = await refresh()
    await run(docs+'/'+linked.id,'DELETE')
    return {original,afterRefresh,afterDelete:await run(figure,'GET')}
  },'/src/localVault.ts')
  expect(afterRefresh).toEqual(original)
  expect(afterDelete).toEqual(original)
})

test('LocalVault refreshes visible linked files by hash and keeps document identity on edits', async ({ page }) => {
  await page.goto('/')
  const result = await page.evaluate(async () => {
    const { localRequest } = await import('../src/localVault.ts')
    const { id } = await localRequest<{ id: string }>('', 'POST', { subject: 'Science', chapter: 'Oceans' })
    const root = '/' + id
    const docs = root + '/documents'
    async function refresh(files: Record<string, string>) {
      const entries = await Promise.all(Object.entries(files).map(async ([path, text]) => {
        const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
        return { path, hash: Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('') }
      }))
      const { changes, removed } = await localRequest<{
        changes: { path: string; id: string; hash: string }[]; removed: string[]
      }>(root + '/folder', 'POST', { entries })
      for (const link of changes) {
        const file = new File([files[link.path]], link.path.split('/').at(-1)!)
        await localRequest(docs + '/stream', 'POST', { file, stage: async () => {}, link })
      }
      for (const doc of removed) await localRequest(docs + '/' + doc, 'DELETE')
      return { changes: changes.length, removed: removed.length,
        docs: await localRequest<import('../src/api').SourceDocument[]>(docs, 'GET') }
    }
    const initial = { 'a/lecture.md': 'Tide', 'b/lecture.md': 'Moon', '.obsidian/a.md': 'hidden',
      '.secret.md': 'secret', 'tmp.dat': 'ignore', 'sub/.log/b.pdf': 'private' }
    const first = await refresh(initial)
    const unchanged = await refresh(initial)
    const changed = await refresh({ 'a/lecture.md': 'Ocean', 'c.TXT': 'Wind' })
    const read = (doc: string) => localRequest<import('../src/api').Citation>(docs + '/' + doc + '/pages/1', 'GET')
    const text = (await read(first.docs[0].id)).page_text
    const archive = await localRequest<import('../src/syncVault').Archive>('/sync', 'GET')
    const changes = archive.events.filter(e => e.entity_kind === 'documents' && e.entity_id === first.docs[0].id)
    const originals = changes.map(e => atob(archive.blobs[e.blob_hashes[0]]))
    const pathsLeaked = JSON.stringify(archive.events).includes('/lecture.md')
    const restored = await refresh(initial)
    return { first, unchanged, changed, restored, text, originals, pathsLeaked,
      stale: await read(first.docs[1].id).then(() => true, () => false) }
  })
  expect(result.first.changes).toBe(2)
  expect(result.first.docs.map(doc => doc.folder)).toEqual(['a', 'b'])
  expect(result.unchanged).toEqual({ ...result.first, changes: 0 })
  expect(result.changed).toMatchObject({ changes: 2, removed: 1 })
  expect(result.changed.docs).toHaveLength(2)
  expect(result.changed.docs[1].name).toBe('c.TXT')
  expect(result.changed.docs.map(doc => doc.folder)).toEqual(['a', undefined])
  expect(result.text).toBe('Ocean')
  expect(result.originals).toEqual(['Tide', 'Ocean'])
  expect(result.pathsLeaked).toBe(false)
  expect(result.restored.docs[1].id).not.toBe(result.first.docs[1].id)
  expect(result.stale).toBe(false)
})
