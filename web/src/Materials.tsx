import { Combobox } from './Popover'
import { detectCards, type BankItem } from './packs/examBank'
import { TemporaryCards } from './packs/QuestionCards'
import { fieldRadius } from './fieldRadius'
import { MediaImport } from './MediaStudy'
import { ScanPreview } from './ScanPreview'
import { LinkedFolder } from './LinkedFolder'
import { windowsDesktop, readLinkedFile, isMaterialPath, materialAccept, materialFormats, type FolderLink } from './folders'
import { diagnostic, fileLabel } from './filePrivacy'
import { server } from './storage'
import { useLanguage, type Translate } from './language'
import { Figures, locator } from './Reading'
import { isQuestionFile, questionPage } from './markdown'
import { LinkedSources } from './LinkedSources'
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BookOpen, Captions, ChevronDown, FilePlus2, FileText, FolderOpen, FolderTree, Layers, Plus, Search, Text, Upload, X } from 'lucide-react'
import './materials.css'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { EmbeddingApproval, importDocument, request, stages, type IngestionStage, type Citation, type Workbench, type SourceDocument } from './api'

const cancelled = '已取消外发。'
// LocalVault and Hub report the same errors with and without a final Chinese full stop.
const materialErrors = new Map(Object.entries({
  '请填写资料名称和正文': 'Enter a source name and some text.',
  '请填写有效的资料名称': 'Enter a valid source name.',
  '请提供非空的有效正文': 'Enter valid, nonempty text.',
  '请为未解析的单元补录有效正文': 'Enter the missing text for an unparsed unit.',
  '只能补录当前资料中尚未解析的页': 'Choose an unparsed page in this source to enter its text.',
  '请提供有效的 TXT 纯文本，支持 UTF-8、带 BOM 的 UTF-16 和 GB18030': 'Choose a plain TXT file in UTF-8, UTF-16 with BOM or GB18030.',
  '请将 Markdown 文件另存为 UTF-8 后重试': 'Save the Markdown file as UTF-8 and retry.',
  '文件内容不完整，请重新导出后重试': 'The file is incomplete. Export it again and retry.',
  '文件解压后超过 256 MB，请分卷导入': 'The extracted files exceed 256 MB. Split the file and import each part.',
  '解压后超过 256 MB，请拆分后重试': 'The extracted files exceed 256 MB. Split the file and retry.',
  '压缩包存在重复条目，请重新导出文件': 'The archive has duplicate entries. Export the file again.',
  '请将插图转为 PNG 或 JPEG 后重试': 'Convert the figure to PNG or JPEG and retry.',
  '无法读取插图，请检查图片或重新导出文件': 'Cannot read a figure. Check the image or export the file again.',
  '请上传未加密的 PDF': 'Choose an unencrypted PDF.',
  '无法打开 PDF，请检查文件或粘贴文字': 'Cannot open the PDF. Check the file or paste the text.',
  '请另存为不含自定义实体的 UTF-8 XML 后重试': 'Save as UTF-8 XML without custom entities and retry.',
  '请将 EPUB 章节打包到文件内': 'Include all chapters in the EPUB file.',
  '请为思维导图节点填写标题后重试': 'Give each mind map node a title and retry.',
  '请检查思维导图的文件类型': 'Check the mind map file type.',
  '无法读取导图，请检查节点标题或重新导出文件': 'Cannot read the mind map. Check the node titles or export it again.',
  '不支持此文件格式，请检查文件扩展名': 'Unsupported format. Check the file extension.',
  '文件不可用，请刷新目录': 'The file is unavailable. Refresh the folder.',
  '文件已变化，请重新扫描': 'The file has changed. Scan the folder again.',
  '目录清单无效，请重新扫描': 'Invalid folder path. Choose the folder again.',
  '请先完成进行中的测验': 'Finish the current quiz first.',
  '导入连接中断，请检查资料列表': 'The import connection was interrupted. Check your sources before retrying.',
  '请重新配置嵌入服务': 'Configure the embedding service again.',
  '向量服务暂不可用或返回数据无效，请重试': 'The vector service was unavailable or returned invalid data. Retry the request.',
  '请检查填写内容': 'Check the information you entered.',
  '请核对题目、四个不同选项和答案': 'Check the question, four distinct choices and answer key.',
  '请提供四个互异的选项或判断题，并核对标准答案': 'Enter four distinct choices or use true or false. Check the answer key.',
  '请核对题目、答案和原文后确认导入': 'Confirm the question, answer and source before saving.',
  '请先退出冲刺': 'Exit the sprint first.',
  '请先退出冲刺，再删除学习记录': 'Exit the sprint before clearing study history.',
  '请先完成本轮未交的练习，再删除学习记录': 'Finish the current practice before clearing study history.',
  '请先交卷，再修改本轮测验涉及的章节与考点': 'Submit the quiz before editing its chapter or topics.',
  '请先交卷，再查看资料': 'Submit the quiz before viewing sources.',
  '排除页超出范围': 'Select pages in this source.',
  '排除页必须是资料中的有效页码': 'Select pages in this source.',
  '资料不存在或排除页超出范围': 'Check that the source and selected pages still exist.',
  '原文已移除或排除': 'The original text was removed or excluded.',
  '资料不存在': 'This source no longer exists.',
  '插图校验失败，请重新导入': 'Could not verify the figure. Import the source again.',
  '访问令牌无效，请检查 VERAFOLIO_ACCESS_TOKEN': 'Check the access token in your server settings.',
}))
for (const ext of ['.docx', '.pptx', '.xlsx', '.epub', '.xmind']) {
  materialErrors.set(`无法读取 ${ext}，请检查文件或重新导出后重试`, `Cannot read ${ext}. Check the file or export it again.`)
}

export function explainMaterialError(t: Translate, reason: string, fallback: string) {
  if (reason === cancelled) return t(cancelled, 'Sending cancelled.')
  if (reason === 'Failed to fetch') return t('请检查连接后重试。', 'Check your connection and retry.')
  const translated = materialErrors.get(reason.replace(/。$/, ''))
  return translated ? t(reason, translated) : fallback
}

type TransferState = { stage: IngestionStage | 'waiting' } | { stage: 'failed'; reason: string }
type Transfer = { id: string; file: File | FolderLink; attempt: number } & TransferState

function RemoveSource({ name, path, onRemoved }: { name: string; path: string; onRemoved: () => void }) {
  const { t } = useLanguage()
  const [confirming, setConfirming] = useState(false)
  const remove = useMutation({
    networkMode: 'always',
    mutationFn: () => request<void>(path, 'DELETE'),
    onSuccess: async () => {
      await onRemoved()
      setConfirming(false)
    },
  })
  return (
    <div className="remove">
      {confirming ? (
        <>
          <p>{t('将永久删除「' + name + '」及正文和索引，无法撤销。', 'Permanently delete “' + name + '” and its text and index. This cannot be undone.')}</p>
          <div className="flex gap-2 flex-wrap">
            <button disabled={remove.isPending} onClick={() => setConfirming(false)}>
              {t('取消删除', 'Cancel deletion')}
            </button>
            <button disabled={remove.isPending} className="danger" onClick={() => remove.mutate()}>
              {t('永久删除资料', 'Permanently delete source')}
            </button>
          </div>
          {remove.error && (
            <p role="alert">
              {explainMaterialError(t, remove.error.message, t('删除失败，请检查连接后重试。', 'Deletion failed. Check your connection and retry.'))}
            </p>
          )}
        </>
      ) : (
        <button className="danger" onClick={() => {
          remove.reset()
          setConfirming(true)
        }}>{t('删除资料', 'Delete source')}</button>
      )}
    </div>
  )
}

export function useDocuments(space: string, enabled = true) {
  return useQuery({
    queryKey: ['documents', space],
    queryFn: () => request<SourceDocument[]>('/' + space + '/documents'),
    enabled,
    gcTime: 0,
  })
}

export function QuestionEntry({ space, citation, topics }: {
  space: string
  citation: Citation
  topics: string[]
}) {
  const { t } = useLanguage()
  const client = useQueryClient()
  const [judgement, setJudgement] = useState(false)
  const recognized = isQuestionFile(citation.page_text) ? questionPage(citation.page_text) : null
  const [confirmed, setConfirmed] = useState(false)
  const submit = useMutation({
    networkMode: 'always',
    mutationFn: (form: HTMLFormElement) => {
      const values = new FormData(form)
      return request('/' + space + '/questions', 'POST', {
        document_id: citation.document_id,
        page: citation.page,
        topic: values.get('topic'),
        prompt: values.get('prompt'),
        options: judgement ? ['√', '×'] : String(values.get('options')).trim().split(/\r?\n/),
        answer: values.get('answer'),
        confirm: confirmed,
      })
    },
    onSuccess: async (_, form) => {
      form.reset()
      setConfirmed(false)
      setJudgement(false)
      await client.invalidateQueries({ queryKey: ['space', space] })
    },
  })
  return (
    <details className="materials question-entry">
      <summary><FilePlus2 aria-hidden />{t('从本页录入试题', 'Add a question from this page')}<ChevronDown aria-hidden /></summary>
      {!topics.length ? <p>{t('请在学习资料中为本页添加考点。', 'Add a topic for this page in Sources.')}</p> : (
        <form aria-label={t('录入试题', 'Add a question')} onSubmit={event => {
          event.preventDefault()
          submit.mutate(event.currentTarget)
        }}>
          <p>{citation.document} · {locator(t, citation)}</p>
          {recognized && <p>{recognized.valid
            ? t('已识别单选题。原题可直接练习，核对后可录入个人题库。','Choice question recognized. You can practice now or verify and save it.')
            : t('请补全题干、选项和答案后核对。','Complete and check the question, choices and key.')}</p>}
          <fieldset disabled={submit.isPending} onChange={() => {
            setConfirmed(false)
            submit.reset()
          }}>
            <div className="question-fields">
              <label>{t('所属考点', 'Topic')}
                <Combobox name="topic" required options={topics.map(topic => ({value:topic,label:topic}))} />
              </label>
              <label>{t('题型', 'Question type')}
                <Combobox value={judgement ? 'judge' : 'choice'} onChange={type => setJudgement(type === 'judge')} options={[
                  {value:'choice', label:t('单选题','Single choice')}, {value:'judge',label:t('判断题','True or false')},
                ]} />
              </label>
            </div>
            <label>{t('题干', 'Question')}<textarea ref={fieldRadius} name="prompt" rows={2} required maxLength={2048} defaultValue={recognized?.prompt} /></label>
            <label hidden={judgement}>{t('四个选项（按 A 至 D 的顺序，每行一个）', 'Four choices (A through D, one per line)')}
              <textarea ref={fieldRadius} name="options" rows={4} disabled={judgement} required defaultValue={recognized?.options.join('\n')} />
            </label>
            <label>{t('标准答案', 'Answer key')}
              <Combobox key={String(judgement)} name="answer" defaultValue={judgement ? '' : recognized?.answer || ''} required
                options={[{value:'', label:t('请选择','Choose one'), disabled:true},
                  ...[...(judgement ? '√×' : 'ABCD')].map(key => ({value:key,label:key}))]} />
            </label>
          </fieldset>
          <p>{t('录入时已知答案，此题不计入独立正确记录。', 'You know the answer, so this question cannot count as an independent pass.')}</p>
          <div className="question-confirm">
            <label>
              <input type="checkbox" checked={confirmed} disabled={submit.isPending}
                onChange={event => setConfirmed(event.target.checked)} /> {t('我已核对题目、答案和出处', 'I checked the question, answer and source')}
            </label>
            <button className="primary" disabled={!confirmed || submit.isPending}>{t('确认录入', 'Save question')}</button>
          </div>
          {submit.isSuccess && <p role="status">{t('已录入个人题库，可继续录题或开始测验。', 'Question saved. Add another or start the quiz.')}</p>}
          {submit.error && <p role="alert">{explainMaterialError(t, submit.error.message, t('录入失败，请检查连接后重试。', 'Unable to save. Check your connection and retry.'))}</p>}
        </form>
      )}
    </details>
  )
}

type OpenSource = (doc: string, page: number, quiz: boolean | 'visual' | 'media') => void

function SourceItem({ doc, workbench, open, save, showScan, onRemoved }: {
  doc: SourceDocument
  workbench: Workbench
  open: OpenSource
  save: (suffix: string, method: string, body: object) => void
  showScan: boolean
  onRemoved: () => void
}) {
  const { t } = useLanguage()
  const { id: space, quiz_pending: quizPending } = workbench
  // Mount the editor on first use and retain unsaved text when folded.
  const [expanded, setExpanded] = useState<boolean | undefined>(showScan ? true : undefined)
  const [selected, setSelected] = useState(1)
  const unavailable = new Set([...doc.scan_pages, ...doc.excluded_pages])
  const page = selected > doc.page_count || unavailable.has(selected)
    ? doc.unit_labels.findIndex((_, i) => !unavailable.has(i + 1)) + 1 : selected
  const inScope = server || workbench.available_chapters.includes(doc.chapter)
  const canRead = page > 0 && !quizPending && inScope
  const paginated = doc.unit_labels[0] === 'Page 1'
  const label = (n: number) => doc.unit_labels[n - 1]
  const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`
  const pages = t(`共 ${doc.page_count} 页`, count(doc.page_count, 'page'))
  const read = t('进入精读', 'Read')
  const transcript = t('学习字幕', 'Study transcript')
  const filename = 'source-name-' + doc.id
  return <div className="source" data-document={doc.id} data-stage="ready">
    <div className="source-line">
      <button className="source-title" title={doc.name}
        aria-label={paginated ? doc.name + ' ' + pages : doc.name}
        aria-expanded={!!expanded} aria-controls={'source-' + doc.id}
        onClick={() => setExpanded(!expanded)}>
        <FileText aria-hidden /><span id={filename}>{doc.name}</span><ChevronDown aria-hidden />
      </button>
      {!quizPending && doc.media && <button title={transcript} aria-label={transcript} aria-describedby={filename}
        onClick={() => open(doc.id, page, 'media')}><Captions aria-hidden /></button>}
      {canRead && !expanded && <button className="source-read" title={read} aria-label={read} aria-describedby={filename}
        onClick={() => open(doc.id, page, false)}><BookOpen aria-hidden /><span>{read}</span></button>}
    </div>
    {!!doc.scan_pages.length && <p className="scan">{t(`第 ${doc.scan_pages.join('、')} 页未解析`,
      `Text missing on ${doc.scan_pages.length === 1 ? 'page' : 'pages'} ${doc.scan_pages.join(', ')}`)}</p>}
    {page > 0 && !quizPending && !inScope &&
      <p>{t('请先将该资料所在章节加入学习范围。', 'Add this chapter to your study scope first.')}</p>}
    <div id={'source-' + doc.id} hidden={!expanded}>
      <div className="source-options">
        {(paginated || !doc.scan_pages.length) && <p>
          {paginated && pages}{paginated && !doc.scan_pages.length ? ' · ' : ''}
          {!doc.scan_pages.length && <span>{t('全部已解析', 'Fully parsed')}</span>}
        </p>}
        <p className="source-counts">
          {t('就绪', 'Ready')} · <span>{t(`${doc.page_count} 个单元`, count(doc.page_count, 'unit'))}</span>{' · '}
          <span>{t(`${doc.figure_count} 幅插图`, count(doc.figure_count, 'figure'))}</span>{' · '}
          <span>{t(`${doc.indexed_chunks} 个索引块`, count(doc.indexed_chunks, 'indexed chunk'))}</span>
        </p>
        {doc.excluded_pages.length > 0 && <p>{paginated
          ? t(`已排除第 ${doc.excluded_pages.join('、')} 页`, `Excluded pages · ${doc.excluded_pages.join(', ')}`)
          : t('已排除 ', 'Excluded ') + doc.excluded_pages.map(label).join(', ')}</p>}
        {expanded !== undefined && <>
          {canRead && expanded && <>
            <label>{t('阅读起点', 'Start at')}
              <Combobox value={String(page)} onChange={value => setSelected(Number(value))}
                options={doc.unit_labels.map((label,i) => ({value:String(i+1), disabled:unavailable.has(i+1),
                  label:locator(t, {page:i+1,label})}))} />
            </label>
            <div className="source-actions">
              <button onClick={() => open(doc.id, page, false)}>{read}</button>
              <button onClick={() => open(doc.id, page, true)}>{t('直接测验', 'Start quiz')}</button>
              {!!doc.figure_hashes[page - 1].length && <button onClick={() => open(doc.id, page, 'visual')}>
                {t('识图练习', 'Visual practice')}
              </button>}
            </div>
          </>}
          {!quizPending && doc.scan_pages.filter(n => !doc.excluded_pages.includes(n)).map(page => (
            <ScanPreview key={page + ':' + doc.figure_hashes[page - 1].join(',')}
              doc={doc} page={page} space={space} save={save} />
          ))}
          <form
            onSubmit={(event) => {
              event.preventDefault()
              const values = new FormData(event.currentTarget)
              const excluded_pages = values.getAll('excluded').map(Number)
              if (quizPending) return void save('/' + doc.id, 'PATCH', { excluded_pages })
              save('/' + doc.id, 'PATCH', {
                chapter: values.get('chapter'),
                topics: String(values.get('topics'))
                  .split('\n')
                  .map((item) => item.trim())
                  .filter(Boolean),
                excluded_pages,
              })
            }}
          >
            {quizPending ? <p>{t('交卷后可编辑章节和考点。排除资料页会移除相关试题及作答。', 'Edit chapters and topics after submitting. Excluding a page removes related questions and answers.')}</p> : (
              <>
                <label>
                  {t('章节草稿', 'Chapter draft')}
                  <input name="chapter" defaultValue={doc.chapter} required maxLength={80} />
                </label>
                <label>
                  {t('考点草稿（每行一个）', 'Topic drafts (one per line)')}
                  <textarea ref={fieldRadius} name="topics" defaultValue={doc.topics.join('\n')} rows={3} />
                </label>
              </>
            )}
            <fieldset>
              <legend>{t('排除页不会出现在检索或引用中', 'Excluded pages are omitted from searches and citations')}</legend>
              <div className="source-pages">
                {Array.from({ length: doc.page_count }, (_, i) => i + 1).map((number) => (
                  <label key={number}>
                    <input
                      type="checkbox"
                      name="excluded"
                      value={number}
                      defaultChecked={doc.excluded_pages.includes(number)}
                    />
                    {paginated ? t(`排除第 ${number} 页`, `Exclude page ${number}`) : t('排除 ', 'Exclude ') + label(number)}
                  </label>
                ))}
              </div>
            </fieldset>
            <button className="primary">{t('保存范围', 'Save scope')}</button>
          </form>
          {expanded && <RemoveSource name={doc.name} path={'/' + space + '/documents/' + doc.id} onRemoved={onRemoved} />}
        </>}
      </div>
    </div>
  </div>
}

function sourceTree(documents: SourceDocument[], item: (doc: SourceDocument) => ReactNode) {
  type Branch = { children: Map<string, Branch>; documents: SourceDocument[]; count: number }
  const branch = (): Branch => ({ children: new Map(), documents: [], count: 0 })
  const root = branch()
  for (const doc of documents) {
    let parent = root
    if (doc.folder) for (const name of doc.folder.split('/')) {
      if (!parent.children.has(name)) parent.children.set(name, branch())
      parent = parent.children.get(name)!
      parent.count++
    }
    parent.documents.push(doc)
  }
  function render(node: Branch): ReactNode {
    return <>
      {[...node.children].map(([name, child]) => (
        <details className="source-folder" key={name} open>
          <summary><ChevronDown aria-hidden /><FolderOpen aria-hidden /><span>{name}</span><small>{child.count}</small></summary>
          <div>{render(child)}</div>
        </details>
      ))}
      {node.documents.map(item)}
    </>
  }
  return render(root)
}

export function Materials({ workbench, refresh, open, configureRetrieval, openOnMount, openBank }: {
  openBank?: () => void
  openOnMount: boolean
  open: OpenSource
  configureRetrieval: (event: React.MouseEvent<HTMLButtonElement>) => void
  workbench: Workbench
  refresh: (document?: string, excluded?: number[], added?: string) => Promise<void>
}) {
  const { t } = useLanguage()
  const { id: space, quiz_pending: quizPending } = workbench
  const path = '/' + space + '/documents'
  const documents = useDocuments(space)
  const [importing, setImporting] = useState(openOnMount)
  const [pasting, setPasting] = useState(false)
  const [paste, setPaste] = useState({ name: '', text: '' })
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    if (openOnMount) dialog.current!.showModal()
  }, [openOnMount])
  const picker = useRef<HTMLInputElement>(null)
  const folderPicker = useRef<HTMLInputElement>(null)
  const [skipped, setSkipped] = useState(0)
  const [queue, setQueue] = useState<Transfer[]>([])
  const waiting = queue.filter(item => item.stage === 'waiting').length
  const labels = {
    waiting: t('等待导入', 'Queued'), reading: t('读取', 'Reading'), parsing: t('解析', 'Parsing'),
    extracting: t('提取插图', 'Extracting figures'), chunking: t('切块', 'Chunking'), indexing: t('向量化', 'Indexing'),
  }
  const [scan, setScan] = useState('')
  const [saving, setSaving] = useState(false)
  const importingMedia = useIsMutating({mutationKey:['media-import',space]}) > 0
  const [message, setMessage] = useState<'added' | 'saved' | 'removed'>()
  const [failure, setFailure] = useState<{ action: 'search' | 'save'; reason: string }>()
  const prior = useRef<{space:string;query:string} | undefined>(undefined)
  const [searching, setSearching] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [query, setQuery] = useState('')
  const searchButton = useRef<HTMLButtonElement>(null)
  const searchLabel = t('搜索资料', 'Search materials')
  const canSearch = !quizPending && !documents.error && !!documents.data?.length
  const [approval, setApproval] = useState<{
    preview: EmbeddingApproval['preview']
    confirm: () => void
    cancel?: () => void
  }>()
  const [result, setResult] = useState<{
    sources: SourceDocument[] | undefined
    hits: (Citation & { document_id: string })[]
  }>()

  function discard(file: Transfer['file']) {
    setQueue(items => items.filter(item => item.file !== file))
  }

  async function upload(files: Transfer['file'][], embedding_consent?: EmbeddingApproval['preview']) {
    setSaving(true)
    setMessage(undefined)
    setFailure(undefined)
    setResult(undefined)
    let first: string | undefined
    for (const [index, file] of files.entries()) {
      const attempt = (queue.find(item => item.file === file)?.attempt ?? 0) + 1
      function update(state: TransferState) {
        setQueue(items => items.map(item => item.file === file ? { id: item.id, file, attempt, ...state } : item))
      }
      async function progress(stage: IngestionStage) {
        flushSync(() => update({ stage }))
        await new Promise(resolve => setTimeout(resolve, 0))
      }
      await progress('reading')
      let doc: SourceDocument
      try {
        const consent = index === 0 ? embedding_consent : undefined
        doc = file instanceof File ? await importDocument(space, file, progress, consent)
          : await request(path + '/stream', 'POST', { file: await readLinkedFile(space, file), stage: progress,
            embedding_consent: consent, link: file })
      } catch (error) {
        if (error instanceof EmbeddingApproval) {
          if (first) await refresh()
          update({ stage: 'waiting' })
          setApproval({ preview: error.preview, confirm: () => upload(files.slice(index), error.preview),
            cancel: () => {
              update({ stage: 'failed', reason: cancelled })
              if (index + 1 < files.length) void upload(files.slice(index + 1))
            } })
          setSaving(false)
          return
        }
        if (!(error instanceof Error)) throw error
        update({ stage: 'failed', reason: error.message })
        continue
      }
      if (doc.scan_pages.length) setScan(doc.id)
      first ??= doc.id
      discard(file)
    }
    if (first) await refresh(undefined, undefined, first)
    setSaving(false)
  }

  const [choice, setChoice] = useState<{ files: File[]; cards: BankItem[]; practicing: boolean }>()
  async function enqueue(files: FileList | File[] | FolderLink[]) {
    if (busy || choice || !files.length) return
    const batch = [...files]
    if (!server && !quizPending && files instanceof FileList && batch.every(file => file instanceof File)) {
      const wasOpen = dialog.current?.open
      setSaving(true)
      const cards = await detectCards(batch, workbench.subject)
      setSaving(false)
      if (!dialog.current || (wasOpen && !dialog.current.open)) return
      if (cards) {
        setChoice({files:batch, cards, practicing:false})
        if (!dialog.current.open) dialog.current.showModal()
        setImporting(true)
        return
      }
    }
    enqueueDocuments(batch)
  }

  function enqueueDocuments(batch: Transfer['file'][]) {
    dialog.current!.close()
    setQueue(items => [...items, ...batch.map(file => ({ id: crypto.randomUUID(), file, stage: 'waiting' as const, attempt: 0 }))])
    void upload(batch)
  }

  async function search(query: string, embedding_consent?: EmbeddingApproval['preview']) {
    setSearching(true)
    setMessage(undefined)
    setFailure(undefined)
    setResult(undefined)
    try {
      const hits = await request<(Citation & { document_id: string })[]>('/' + space + '/search', 'POST', {
        query, images: true, previous: prior.current?.space === space ? prior.current.query : undefined,
        embedding_consent,
      })
      if (hits.length) prior.current = {space,query}
      setResult({ sources: documents.data, hits })
    } catch (error) {
      if (error instanceof EmbeddingApproval)
        return setApproval({ preview: error.preview, confirm: () => search(query, error.preview) })
      if (!(error instanceof Error)) throw error
      setFailure({ action: 'search', reason: error.message })
    } finally {
      setSearching(false)
    }
  }

  async function save(suffix: string, method: string, body: object) {
    setSaving(true)
    setResult(undefined)
    setMessage(undefined)
    setFailure(undefined)
    try {
      const added = await request<SourceDocument | undefined>(path + suffix, method, body)
      if (added) {
        setPaste({ name: '', text: '' })
        setPasting(false)
        dialog.current!.close()
      }
      if ('excluded_pages' in body && Array.isArray(body.excluded_pages))
        await refresh(suffix.slice(1), body.excluded_pages)
      else await refresh(undefined, undefined, added?.id)
      setMessage(added ? 'added' : 'saved')
    } catch (error) {
      if (error instanceof EmbeddingApproval) {
        const { preview } = error
        return setApproval({
          preview,
          confirm: () => {
            body = { ...body, embedding_consent: preview }
            void save(suffix, method, body)
          },
        })
      }
      if (!(error instanceof Error)) throw error
      setFailure({ action: 'save', reason: error.message })
    } finally {
      setSaving(false)
    }
  }

  const busy = saving || importingMedia || searching || !!approval
  const feedback = <>
    {skipped > 0 && <p role="status">{t(`已跳过 ${skipped} 个不支持或隐藏的文件。`,
      `Skipped ${skipped} unsupported or hidden file${skipped === 1 ? '' : 's'}.`)}</p>}
    {approval && (
      <section className="detail wrap-anywhere" aria-label={t('向量服务外发预览', 'Embedding request preview')}>
        <h3>{t('向量服务外发预览', 'Embedding request preview')}</h3>
        <p>{approval.preview.provider} · {approval.preview.model}</p>
        {approval.preview.passages.map((line, i) => (
          <blockquote key={i} className="whitespace-pre-wrap">{line}</blockquote>
        ))}
        <p>{t('本次授权仅用于计算向量，不包含向对话模型发送资料的权限。', 'Consent covers this embedding request only. It does not authorize sending sources to a chat model.')}</p>
        <button onClick={() => { approval.cancel?.(); setApproval(undefined) }}>{t('取消外发', 'Cancel')}</button>
        <button className="primary" onClick={() => {
          setApproval(undefined)
          approval.confirm()
        }}>{t('仅授权本次请求', 'Allow this request only')}</button>
      </section>
        )}
    {failure && <p role="alert">
      {failure.action === 'search' ? t('无法检索资料。', 'Search failed. ') : t('尚未保存。', 'Not saved. ')}
      {explainMaterialError(t, failure.reason, t('请检查资料和检索设置后重试。', 'Check your sources and retrieval settings, then retry.'))}
    </p>}
  </>

  return (
    <section className="materials" aria-label={t('学习资料', 'Study materials')}
      onDragOver={event => event.preventDefault()} onDrop={event => {
          event.preventDefault()
          enqueue(event.dataTransfer.files)
      }}>
      <div className="source-tools">
        <button className="om-import" aria-haspopup="dialog" disabled={busy} onClick={() => {
          dialog.current!.showModal()
          setSkipped(0)
          setImporting(true)
        }}>
          <Plus aria-hidden />{t('导入资料', 'Import materials')}
        </button>
        {canSearch && <button ref={searchButton} title={searchLabel} aria-label={searchLabel}
          aria-expanded={searchOpen} disabled={busy} onClick={() => setSearchOpen(!searchOpen)}>
          <Search aria-hidden />
        </button>}
        {!quizPending && <LinkedSources key={space} space={space} refresh={refresh} />}
      </div>
      <dialog className="om-import-dialog" ref={dialog} aria-labelledby="om-import-title" onClose={() => {
        setImporting(false)
        setChoice(undefined)
      }}>
        <header>
          <h2 id="om-import-title">{choice?.practicing ? t('题卡练习', 'Question cards') : t('导入资料', 'Import materials')}</h2>
          <button aria-label={choice?.practicing ? t('关闭题卡', 'Close cards') : t('关闭导入', 'Close import')}
            onClick={() => dialog.current!.close()}><X aria-hidden /></button>
        </header>
        {choice && !quizPending ? choice.practicing ? <TemporaryCards space={workbench} cards={choice.cards}/> :
          <section className="grid gap-3">
            <p>{t('识别到题卡', 'Question cards detected')} · {choice.cards.length}</p>
            <p className="wrap-anywhere">{choice.cards[0].stem.slice(0,160)}</p>
            <p>{t('临时练习关闭后不保存。含插图的题库请从专项练习导入完整目录。',
              'Temporary practice ends when closed. For figures, import the entire folder in Subject drills.')}</p>
            <button className="primary" onClick={() => setChoice({...choice, practicing:true})}>
              {t('作为题目打开', 'Open as questions')}</button>
            <button onClick={() => enqueueDocuments(choice.files)}>{t('按普通资料导入', 'Import as documents')}</button>
          </section> : <>
        <fieldset disabled={busy}>
          <div className="om-import-options">
            <input hidden data-import ref={picker} type="file" multiple accept={materialAccept}
              onChange={event => {
                setSkipped(0)
                enqueue(event.currentTarget.files!)
                event.currentTarget.value = ''
              }} />
            <button onClick={() => picker.current!.click()}>
              <Upload aria-hidden />{t('选择文件', 'Choose files')}
            </button>
            <button aria-expanded={pasting} onClick={() => setPasting(!pasting)}>
              <Text aria-hidden />{t('粘贴文字', 'Paste text')}
            </button>
            {!server && !quizPending && <>
              <input hidden type="file" multiple ref={folderPicker} {...{ webkitdirectory: '' }} onChange={event => {
                const files = Array.from(event.currentTarget.files!)
                event.currentTarget.value = ''
                const valid = files.filter(file => isMaterialPath(file.webkitRelativePath || file.name))
                setSkipped(files.length - valid.length)
                enqueue(valid)
              }} />
              <button onClick={() => folderPicker.current!.click()}>
                <FolderOpen aria-hidden />{t('选择文件夹', 'Choose folder')}
              </button>
              {openBank && <button onClick={() => {
                dialog.current!.close()
                openBank()
              }}>
                <FolderTree aria-hidden />{t('导入题库文件夹', 'Import bank folder')}
              </button>}
            </>}
          </div>
          {pasting ? (
            <form onSubmit={event => {
              event.preventDefault()
              save('', 'POST', paste)
            }}>
              <label>
                {t('资料名称', 'Source name')}
                <input autoFocus name="name" required maxLength={255} pattern=".*\S.*"
                  value={paste.name} onChange={event => setPaste({ ...paste, name: event.target.value })} />
              </label>
              <label>
                {t('资料正文', 'Source text')}
                <textarea ref={fieldRadius} name="text" required rows={5} placeholder={t('空行分隔的段落各计为一页', 'Separate pages with blank lines')}
                  value={paste.text} onChange={event => setPaste({ ...paste, text: event.target.value })} />
              </label>
              <button className="primary">{t('导入文字', 'Import text')}</button>
            </form>
          ) : (
            <p>{t('或拖放到这里', 'Or drop files here')} · {materialFormats.join(', ')}</p>
          )}
          {!quizPending && <MediaImport space={space} approve={setApproval} added={async id => {
            await refresh()
            if (!dialog.current?.open) return
            dialog.current.close()
            open(id, 1, 'media')
          }} />}
          {windowsDesktop && !server && !quizPending && documents.data &&
            <LinkedFolder space={space} documents={documents.data} enqueue={enqueue} refresh={refresh} />}
        </fieldset>
        <p className="import-privacy">

          {t('默认仅在本地检索。使用外部向量服务前，请逐次确认待发送的内容。', 'Search stays local by default. Review each request before sending text to an external embedding provider.')}
        </p>
        {importing && feedback}
        </>}
      </dialog>
      {canSearch && searchOpen && (
        <div className="source-search" onKeyDown={event => {
          if (event.key === 'Escape' && !event.nativeEvent.isComposing && !busy) {
            event.stopPropagation()
            setSearchOpen(false)
            searchButton.current!.focus()
          }
        }}>
          <form onSubmit={event => {
            event.preventDefault()
            if (!busy) search(query)
          }}>
            <label>{t('追问资料', 'Search sources')}
              <input name="query" autoFocus readOnly={busy} value={query} onChange={event => setQuery(event.target.value)}
                placeholder={t('关键词或问题', 'Keywords')} required maxLength={500} pattern=".*\S.*" />
            </label>
            <button disabled={busy}>{t('查原文', 'Search')}</button>
          </form>
          <button type="button" disabled={busy} onClick={configureRetrieval}>
            <Layers aria-hidden/>{t('向量数据库', 'Vector database')}
          </button>
          {result &&
            result.sources === documents.data &&
            (result.hits.length ? (
              result.hits.map((hit) => (
                <section key={hit.document_id + hit.page} className="detail" aria-label={t('资料原文出处', 'Source citation')}>
                  <h3>
                    {hit.document} · {locator(t, hit)}
                  </h3>
                  {/\bmod\b|[=＋+−×÷∑∫]/i.test(hit.passage) ? (
                    <mark className="passage-formula" tabIndex={0}>
                      {hit.passage}
                    </mark>
                  ) : (
                    <mark>{hit.passage}</mark>
                  )}
                  <Figures citation={hit} />
                  <details>
                    <summary>{t('查看整页', 'View full page')}</summary>
                    {hit.page_image && <img src={hit.page_image} alt={locator(t, hit)} />}
                    <p className="whitespace-pre-wrap">{hit.page_text}</p>
                  </details>
                </section>
              ))
            ) : (
              <p role="status">{t('当前资料无法确认，请换个关键词或补充原文。', 'No matching passages. Try a different keyword or add source text.')}</p>
            ))}
        </div>
      )}
      {!importing && feedback}
      <p role="status">{saving ? t('正在保存…', 'Saving…') : searching ? t('正在检索…', 'Searching…')
        : message === 'added' ? t('已导入，请核对学习范围。', 'Imported. Check the study scope.')
        : message === 'saved' ? t('已保存。', 'Saved.')
        : message === 'removed' && t('已删除资料。', 'Source deleted.')}</p>
      {documents.error && <p role="alert">{t('无法读取资料，请刷新重试。', 'Unable to read sources. Refresh to retry.')}</p>}
      <fieldset disabled={busy}>
        {waiting > 1 && <p>{t(`${waiting} 个文件等待导入`, `${waiting} files queued`)}</p>}
        {queue.map(item => {
          const { file, stage, attempt } = item
          if (waiting > 1 && stage === 'waiting') return null
          const name = file instanceof File ? fileLabel(file.name) : file.path
          return (
          <div className="source" key={item.id} data-stage={stage}>
            <strong>{name}</strong>
            {stage === 'failed' ? <>
              <p role="alert">{t(`第 ${attempt} 次导入失败`, `Import failed (attempt ${attempt})`)} · {explainMaterialError(t, item.reason,
                server ? diagnostic(item.reason) : t('请检查文件和检索设置。', 'Check the file and your retrieval settings.'))}</p>
              <p>{item.reason === cancelled
                ? t('重试时可再次核对外发内容。', 'Retry to review what will be sent.')
                : t('可重试此文件，或移除后选择修复的副本。', 'Retry this file, or remove it and choose a repaired copy.')}</p>
              <div className="flex gap-2">
                <button onClick={() => upload([file])}>{t('重试', 'Retry')}</button>
                <button onClick={() => discard(file)}>{t('移除', 'Remove')}</button>
              </div>
            </> : <>
              <span role="status">{labels[stage]}</span>
              <progress className="w-full" max={stages.length + 1} value={stage === 'waiting' ? 0 : stages.indexOf(stage) + 1}
                aria-label={name + ' · ' + labels[stage]} />
            </>}
          </div>
        )})}
        {!documents.error && documents.data &&
          sourceTree(documents.data, doc => (
            <SourceItem key={doc.id} doc={doc} workbench={workbench} open={open} save={save}
              showScan={scan === doc.id} onRemoved={() => {
                setResult(undefined)
                setMessage('removed')
                void refresh(doc.id)
              }} />
          ))}
      </fieldset>
    </section>
  )
}
