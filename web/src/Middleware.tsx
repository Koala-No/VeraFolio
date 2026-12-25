import { Combobox } from './Popover'
import { useMutation, useQuery, useQueryClient, type UseMutationResult } from '@tanstack/react-query'
import type { Retrieval } from './retrieval'
import { RetrievalSettings } from './RetrievalSettings'
import { useEffect, useRef, useState, type Ref } from 'react'
import { flushSync } from 'react-dom'
import { ArrowUp, ArrowDown, ChartNoAxesColumn, Check, ChevronRight, ExternalLink, Plus, RefreshCw, Trash2, PlugZap, Pencil, Eye, EyeOff } from 'lucide-react'
import { request, type Space } from './api'
import { lessonText } from './lessonText'
import { useLanguage } from './language'
import { activateProvider, audioRequirement, configureProvider, discoverModels, localSettings, providerCards, removeProvider,
  type Middleware, type Models, type ProviderCard } from './providers'
import { ModelRequestError } from './modelHttp'
import './providerSettings.css'
import { presetFor, providerPresets, setupGuide } from './providerPresets'
import { server } from './storage'
import { webSearchAvailable } from './webSearch'
import { hasDesktopPython, setTraceRuntime, useTraceRuntime, type TraceRuntime } from './traceRuntime'
import { useDesktopPython } from './DesktopPython'

type OpenSettings = (page: 'general' | 'appearance' | 'readiness' | 'models' | 'retrieval' | 'sync', field?: string) => void

function ReadinessMatrix({ check, readiness, audio_languages, editable, remote, hasIndex, openSettings }:
  Pick<Middleware, 'readiness' | 'audio_languages' | 'editable'> & { check: (id: keyof Middleware['readiness']) => Promise<void>; remote: boolean; hasIndex: boolean; openSettings: OpenSettings }) {
  const { t, output, setOutput } = useLanguage()
  const detection = useMutation({ mutationFn: check, networkMode: 'always' })
  const runtime = useTraceRuntime()
  const python = useDesktopPython(runtime === 'cpython')
  const audio = audioRequirement(t, output, audio_languages)
  const labels = {
    ready: ['ok', t('就绪', 'Ready')],
    local_fallback: ['warn', t('本地替代', 'Local fallback')],
    blocked: ['err', t('未就绪', 'Blocked')],
  }
  const guide = (anchor: string, label: string) =>
    <a className="om-setup-guide" href={setupGuide + '#' + anchor} target="_blank" rel="noreferrer">{label}<ExternalLink aria-hidden /></a>
  const configure = (label: string, page: Parameters<OpenSettings>[0], field: string) =>
    <button onClick={() => openSettings(page, field)}>{label}<ChevronRight aria-hidden /></button>
  const connect = configure(server ? t('更换服务器', 'Change hub') : t('连接服务器', 'Connect a hub'), 'sync', t('服务器地址', 'Server URL'))
  const model = (label: string, field: string) => editable ? configure(label, 'models', field)
    : <>{connect}{remote ? guide('hub', t('配置服务器模型', 'Set up hub models')) : guide('device', t('恢复本机存储', 'Restore local storage'))}</>
  const choose = (key: TraceRuntime, label: string) =>
    <button aria-pressed={runtime === key} onClick={() => setTraceRuntime(key)}>{runtime === key && <Check aria-hidden/>}{label}</button>
  const docker = guide('sandbox', t('安装核验镜像', 'Install the verifier'))
  const main = t('主模型', 'Main model')
  const rows = {
    reading: [t('阅读与解析', 'Reading and parsing'), server
      ? t('服务器解析导入的资料。阅读偏好保存在本机。', 'The hub parses imported sources. Reading preferences stay on this device.')
      : t('本机解析文档。可调整字号、行宽、字体和纸张。', 'Parse documents on this device. Adjust text size, width, typeface and paper.'),
      <>{configure(t('阅读设置', 'Reading settings'), 'appearance', t('字号', 'Text size'))}{connect}</>],
    vector: [t('向量检索', 'Vector search'), hasIndex
      ? t('已配置嵌入模型，可按空间选择模型和向量数据库。', 'An embedding model is available. Choose the model and database per space.')
      : t('可按空间选择向量数据库，或配置嵌入模型。', 'Choose a vector database per space or set up an embedding model.'),
      configure(t('设置检索', 'Set up search'), 'retrieval', t('向量数据库', 'Vector database'))],
    tutor: [t('AI 辅导', 'AI tutoring'), remote ? t('此空间使用服务器提供的模型。', 'This space uses the model configured on the hub.') :
      t('在这台设备上连接模型服务。', 'Connect a model provider on this device.'),
      model(t('设置模型', 'Set up models'), remote ? main : t('服务厂商', 'Provider preset'))],
    vision: [t('图像提取', 'Vision extraction'), t('本机可识别中英文。复杂图像可选支持图片的主模型。', 'Local OCR reads Chinese and English. Choose a vision model for complex images.'),
      model(t('设置图像模型', 'Set up vision'), main)],
    sandbox: [t('沙箱核验', 'Sandbox verification'),
      t('内置 MicroPython 可直接运行。选择逐步模拟可查看数组和指针。完整 Python 核验使用服务器 Docker。', 'MicroPython is built in. Choose the simulator to step through arrays and pointers. Full Python verification uses Docker on the hub.'),
      <>{choose('micropython', t('内置 MicroPython', 'Built-in MicroPython'))}
        {choose('local-python', t('Python 逐步模拟', 'Python simulator'))}
        {hasDesktopPython() && choose('cpython', t('本机 CPython', 'Local CPython'))}
        {readiness.sandbox === 'ready' ? choose('python', 'Docker · Python') : docker}{connect}
        {python.controls}</>],
    native: [t('C/C++ 编译', 'C/C++ compilation'),
      t('本机可模拟基础语法。完整编译需要服务器 Docker。', 'Simulate basic syntax locally. Full compilation requires Docker on the hub.'),
      <>{choose('local-c', t('本机 C/C++ 模拟', 'Local C/C++ simulator'))}
        {readiness.native === 'ready' ? <>{choose('c', 'Docker · C')}{choose('cpp', 'Docker · C++')}</> : docker}{connect}</>],
    audio: [t('复习播客', 'Review podcast'), audio ?? t('当前回答语言的语音包已就绪。', 'A voice is ready for the current reply language.'),
      <>{audio && audio_languages.length > 0
        ? <button onClick={() => setOutput(audio_languages[0])}>{audio_languages[0] === 'en-US'
            ? t('切换为英文回答', 'Switch replies to English') : t('切换为中文回答', 'Switch replies to Chinese')}</button>
        : configure(t('设置回答语言', 'Set reply language'), 'general', t('模型输出语言', 'Model output language'))}
        {connect}{audio && guide('audio', t('配置语音', 'Set up audio'))}</>],
    sync: [t('跨设备同步', 'Cross-device sync'), server
      ? t('其他设备连接同一服务器即可打开这些空间。', 'Connect other devices to the same hub for these spaces.')
      : t('可使用同步中心、WebDAV 或 S3。', 'Use a sync hub, WebDAV or S3.'),
      server ? connect : <>{configure(t('设置同步', 'Set up sync'), 'sync', t('同步中心地址', 'Sync hub URL'))}
        {configure('WebDAV / S3', 'sync', t('存储类型', 'Storage type'))}</>],
  } as const
  return <ul aria-label={t('能力就绪矩阵', 'Capability readiness')} className="om-readiness">
    {(Object.keys(rows) as (keyof typeof rows)[]).map(id => {
      const state = id === 'audio' && audio ? 'local_fallback' : readiness[id]
      const [tone, label] = labels[state]
      return <li key={id}>
        <div>
          <div className="om-section-header">{rows[id][0]}<span className={'om-badge om-badge-' + tone}>{label}</span></div>
          <p>{rows[id][1]}</p>
        </div>
        <div className="om-service-actions">
          {rows[id][2]}
          <button disabled={detection.isPending} onClick={() => detection.mutate(id)}>{t('检测环境', 'Check environment')}</button>
          {detection.variables === id && (detection.isError
            ? <span role="alert">{t('环境检测失败，请重试。','Environment check failed. Try again.')}</span>
            : <span role="status">{detection.isPending ? t('检测中…','Checking…') : t('已检查配置 · ', 'Configuration checked · ') + label}</span>)}
        </div>
      </li>
    })}
  </ul>
}

type Usage = { prompt: number; completion: number; cached: number; reasoning: number; first_ms: number; duration_ms: number }

function DeviceUsage() {
  const { t, ui } = useLanguage()
  const [open, setOpen] = useState(false)
  const usage = useQuery({
    queryKey: ['device-usage'], enabled: open, gcTime: 0,
    queryFn: () => request<Usage[]>('/usage'),
  })
  const title = t('本机用量', 'Device usage')
  const records = usage.data
  const latest = records?.at(-1)
  return <details className="om-device-usage" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><ChartNoAxesColumn aria-hidden/>{title}</summary>
    {usage.isError ? <p role="alert">{t('无法读取本机用量。', 'Cannot load usage on this device.')}</p>
      : !records ? <p>{t('正在读取…', 'Loading…')}</p>
      : !latest ? <p>{t('本机暂无用量记录。', 'No usage recorded on this device.')}</p>
      : <section aria-label={title}>
        <p>{t(`本机共 ${records.length} 条记录，仅含词元数和耗时。`,
          `${records.length} device record${records.length === 1 ? '' : 's'}. Only token counts and timings are stored.`)}</p>
        <dl>
          {([['prompt', t('输入词元', 'Input tokens')], ['completion', t('输出词元', 'Output tokens')],
            ['cached', t('缓存命中', 'Cached tokens')], ['reasoning', t('推理词元', 'Reasoning tokens')]] as const)
            .map(([key, label]) => <div key={key}><dt>{label}</dt>
              <dd>{records.reduce((sum, row) => sum + row[key], 0).toLocaleString(ui)}</dd>
            </div>)}
          <div><dt>{t('上次首词元耗时', 'Last time to first token')}</dt><dd>{latest.first_ms} ms</dd></div>
          <div><dt>{t('上次总耗时', 'Last duration')}</dt><dd>{latest.duration_ms} ms</dd></div>
        </dl>
      </section>}
  </details>
}

type ServiceAction = {kind:'save'|'probe'; available:string[]} | {kind:'activate'; revision:string} | {kind:'remove'; revision:string}
type ServiceChange = UseMutationResult<void, Error, ServiceAction>

function ServiceCards({cards, change, adding, edit}: {
  cards: ProviderCard[]; change: ServiceChange; adding: boolean; edit: (add:boolean) => void
}) {
  const { t } = useLanguage()
  const [removing, remove] = useState('')
  if (!cards.length) return null
  return <fieldset className="vf-services" disabled={change.isPending}>
    <div className="om-section-header">
      <h2>{t('我的服务','My providers')}</h2>
      <button type="button" onClick={() => {remove(''); edit(!adding)}}>
        {adding ? t('取消添加','Cancel adding') : <><Plus aria-hidden />{t('添加服务','Add provider')}</>}
      </button>
    </div>
    {cards.map(card => {
      const preset = presetFor(card.endpoint)
      const label = card.name || (preset ? t(preset.zh,preset.en) : new URL(card.endpoint).host)
      return <section className="vf-service" key={card.revision} data-current={card.active} aria-label={label}>
        <span className="vf-provider-mark" aria-hidden>{label.slice(0,1).toUpperCase()}</span>
        <div>
          <strong>{label}</strong>{card.active && <span className="om-badge om-badge-ok">{t('当前使用','Active')}</span>}
          <p>{card.main} · {card.endpoint}</p>
        </div>
        <div className="vf-service-actions">
          {removing === card.revision ? <>
            <span>{t('将删除此配置和密钥。','This removes this profile and key.')}</span>
            <button type="button" onClick={() => remove('')}>{t('取消','Cancel')}</button>
            <button type="button" className="danger" onClick={() => change.mutate({kind:'remove',revision:card.revision})}>
              {t('确认移除','Confirm removal')}
            </button>
          </> : <>
            {card.active
              ? <button type="button" onClick={() => edit(false)}><Pencil aria-hidden />{t('编辑','Edit')}</button>
              : <button type="button" onClick={() => change.mutate({kind:'activate',revision:card.revision})}>
                  {t('切换使用','Use provider')}
                </button>}
            <button type="button" aria-label={t('移除服务','Remove provider')} title={t('移除服务','Remove provider')}
              onClick={() => remove(card.revision)}><Trash2 aria-hidden /></button>
          </>}
        </div>
      </section>
    })}
  </fieldset>
}

function Preset({ address, backup, choose }: { address: string; backup?: boolean; choose: (url: string, model: string) => void }) {
  const { t } = useLanguage()
  const current = presetFor(address)
  const guide = <a className="om-setup-guide" target="_blank" rel="noreferrer" href={current?.docs ?? setupGuide + '#models'}>
    {current ? t('厂商文档', 'Provider docs') : t('配置指南', 'Setup guide')}<ExternalLink aria-hidden />
  </a>
  if (!backup) return <div className="vf-presets">
    <div className="om-section-header">
      <label htmlFor="provider-custom">{t('服务厂商','Provider preset')}</label>
      {guide}
    </div>
    <div className="vf-presets-list" role="group" aria-label={t('选择预设','Choose a preset')}>
      <button type="button" id="provider-custom" aria-label={t('自定义','Custom')} aria-pressed={!current}
        onClick={() => choose('','')}>{t('自定义','Custom')}</button>
      {providerPresets.map(p => <button key={p.url} type="button" aria-pressed={current === p} onClick={() => {
        if (current !== p) choose(p.url,p.model)
      }}>{t(p.zh,p.en)}</button>)}
    </div>
    <p>{current ? address.startsWith('http://localhost:')
      ? t('请先启动本机服务，选择已安装的模型。','Start the local service and choose an installed model.')
      : t('已填好服务地址和推荐模型，输入密钥后可获取你的模型列表。','URL and suggested model filled in. Enter a key to load your models.')
      : t('兼容 OpenAI 的服务可填写接口地址和模型名称。','Enter an OpenAI-compatible base URL and model ID.')}</p>
  </div>
  return <div className="om-preset">
    <label>{t('备用厂商', 'Backup provider')}
      <Combobox value={current?.url ?? ''} onChange={url => choose(url, url ? presetFor(url)!.model : '')}
        options={[{value:'',label:t('自定义','Custom')}, ...providerPresets.map(p=>({value:p.url,label:t(p.zh,p.en)}))]} />
    </label>
    {guide}
  </div>
}

function ModelForm({ settings: { provider, models, providers }, hubPath, active, ref, save, name, adding }: {
  settings: Middleware; hubPath?: string; active: boolean; ref: Ref<HTMLFormElement>
  save: ServiceChange; name?:string; adding:boolean
}) {
  const { t } = useLanguage()
  const [address, setAddress] = useState(provider ?? '')
  const [main, setMain] = useState(models?.main ?? '')
  const [task, setTask] = useState(models?.task ?? '')
  const [embedding, setEmbedding] = useState(models?.embedding ?? '')
  const [search, setSearch] = useState(models?.web_search ?? false)
  const secret = useRef<HTMLInputElement>(null)
  const [visible, setVisible] = useState(false)
  const [available, setAvailable] = useState(models?.available ?? [])
  const [lookup, setLookup] = useState<'idle' | 'pending' | 'failure' | 'empty'>('idle')
  const [refresh, setRefresh] = useState<{ delay: number } | null>(hubPath && !available.length ? { delay: 0 } : null)
  const preset = presetFor(address)
  const canSearch = webSearchAvailable(address, main) || webSearchAvailable(address, task)
  useEffect(() => {
    if (!active || !refresh) return
    const controller = new AbortController()
    const { signal } = controller
    setLookup('pending')
    const timer = window.setTimeout(() => {
      const result = hubPath ? request<string[]>(hubPath + '/models', 'GET', undefined, signal)
        : discoverModels(address.trim(), secret.current!.value.trim(), signal, adding)
      result.then(ids => {
        if (signal.aborted) return
        setAvailable(ids)
        setLookup(ids.length ? 'idle' : 'empty')
        setRefresh(null)
      }, () => {
        if (signal.aborted) return
        setLookup('failure')
        setRefresh(null)
      })
    }, refresh.delay)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [refresh, active, address, hubPath, adding])

  function resetCatalog(automatic: boolean) {
    setAvailable([])
    setLookup('idle')
    setRefresh(automatic ? { delay: 650 } : null)
  }
  function changeAddress(url: string) {
    setVisible(false)
    setAddress(url)
    setSearch(false)
    resetCatalog(false)
  }
  function choose(url: string, model: string) {
    save.reset()
    changeAddress(url)
    setMain(model)
    setTask(model)
    setEmbedding('')
    if (url.startsWith('http://localhost:')) resetCatalog(true)
  }
  return <form ref={ref} autoComplete="off" className="vf-service-editor" onChange={() => save.reset()}
    onSubmit={event => {
      event.preventDefault()
      const button = (event.nativeEvent as SubmitEvent).submitter
      if (!refresh && !save.isPending) save.mutate({kind:button?.id === 'vf-probe' ? 'probe' : 'save', available})
    }}>
  <fieldset disabled={save.isPending} aria-label={t('模型服务', 'Model provider')}>
    {!hubPath && <>
      <h2>{provider ? t('编辑当前服务','Edit active provider') : t('添加模型服务','Add a model provider')}</h2>
      <Preset address={address} choose={choose} />
      <div className="om-preferences">
        <label>{t('服务名称','Provider name')}
          <input name="serviceName" maxLength={64} defaultValue={name} placeholder={preset ? t(preset.zh,preset.en) : t('选填，方便区分账号','Optional account label')} />
        </label>
        <label>{t('服务地址', 'Provider URL')}
          <input name="address" type="url" required value={address} placeholder="https://…/v1"
            onChange={event => changeAddress(event.currentTarget.value)} />
        </label>
        <div className="vf-secret">
          <label htmlFor="vf-secret">{t('API 密钥', 'API key')}</label>
          <div>
            <input key={address} id="vf-secret" ref={secret} name="secret" type={visible ? 'text' : 'password'} autoComplete="new-password"
              onChange={event => resetCatalog(!!preset && !!event.currentTarget.value.trim())}
              placeholder={address && provider === address ? t('地址不变时留空复用', 'Leave blank to reuse at same URL') : t('按服务要求填写','If required by the provider')} />
            <button type="button" aria-label={visible ? t('隐藏密钥','Hide key') : t('显示密钥','Show key')} onClick={() => setVisible(!visible)}>
              {visible ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
            </button>
          </div>
        </div>
      </div>
      <p>{t('密钥只存于此设备，切换服务时独立使用。网页连接需服务支持跨域访问。', 'Keys stay on this device, separate for each profile. Web access requires CORS.')}</p>
    </>}
    <div className="om-model-discovery">
      <p aria-live="polite">{lookup === 'pending' ? t('正在获取模型列表…', 'Loading models…')
        : lookup === 'failure' ? t('无法读取模型列表，可手动填写模型名。', 'Could not load models. Enter model IDs manually.')
        : lookup === 'empty' ? t('服务未列出模型，可手动填写。', 'No models listed. Enter model IDs manually.')
        : available.length ? t(`已获取 ${available.length} 个模型，可选择或输入名称。`, `${available.length} models listed. Select or type an ID.`)
        : preset ? t('填写密钥后自动获取模型列表。', 'Enter a key to load models automatically.')
        : t('可手动填写模型名，或从服务获取列表。', 'Enter model IDs or load them from the provider.')}</p>
      <button type="button" disabled={!address.trim()} onClick={() => {
        if (refresh) { setRefresh(null); setLookup('idle') }
        else setRefresh({ delay: 0 })
      }}><RefreshCw aria-hidden />{refresh ? t('停止获取', 'Stop loading') : t('刷新模型列表', 'Refresh models')}</button>
    </div>
    {preset?.url === 'https://ark.cn-beijing.volces.com/api/v3' &&
      <p>{t('火山方舟可填写已开通的模型 ID，或以 ep- 开头的接入点 ID。', 'Use an enabled Ark model ID or an endpoint ID beginning with ep-.')}</p>}
    <datalist id="om-model-list">{available.map(id => <option key={id} value={id} />)}</datalist>
    <div className="om-preferences om-model-names">
      <label>{t('主模型', 'Main model')}<input required pattern="\S+" name="main" list="om-model-list" maxLength={200} value={main}
        onChange={event => {
          if (!preset && !provider && !hubPath && main === task) setTask(event.currentTarget.value)
          setMain(event.currentTarget.value)
        }} /></label>
      <label>{t('任务模型', 'Task model')}<input required pattern="\S+" name="task" list="om-model-list" maxLength={200} value={task}
        onChange={event => setTask(event.currentTarget.value)} /></label>
      <label>{t('嵌入模型', 'Embedding model')}<input pattern="\S+" name="embedding" maxLength={200} value={embedding}
        onChange={event => setEmbedding(event.currentTarget.value)} placeholder={t('可选', 'Optional')} /></label>
    </div>
    <div className="om-setting-checkbox">
      <label><input type="checkbox" name="web_search" disabled={!canSearch} checked={canSearch && search}
        aria-describedby="om-search-support" onChange={event => setSearch(event.currentTarget.checked)} />
        {t('默认允许联网搜索', 'Allow web search by default')}
      </label>
      <p id="om-search-support">{canSearch
        ? t('适用于首页对话和 AI 辅导中的可用模型，每次发送前可调整。', 'Applies to supported models in home chat and AI tutoring. You can change it before sending.')
        : t('部分通义千问、智谱、豆包、DeepSeek 和 OpenRouter 模型支持联网搜索。', 'Choose a supported Qwen, Zhipu, Doubao, DeepSeek or OpenRouter model to enable web search.')}</p>
    </div>
    <p>{t('检查只向所填服务发送测试文本，可能产生费用。', 'Checks send only test text to the listed providers and may incur charges.')}</p>
    <div className="flex gap-2 flex-wrap my-2">
      <button className="om-settings-submit" disabled={!!refresh}>{save.isPending ? t('正在检查…', 'Checking…') : t('检查并保存', 'Check and save')}</button>
      {!hubPath && <button type="submit" id="vf-probe" disabled={!!refresh}><PlugZap aria-hidden />{t('测试连接','Test connection')}</button>}
    </div>
  </fieldset>
  {save.isError && <p role="alert">{save.error instanceof ModelRequestError
    ? t(`服务返回 ${save.error.status}，未保存。`, `Provider returned ${save.error.status}. Not saved.`) +
      ([401,403].includes(save.error.status) ? t('请核对密钥和账号权限。',' Check key and permissions.')
        : save.error.status === 429 ? t('请检查额度或稍后再试。',' Check quota or retry later.')
        : t('请核对服务地址和模型名称。',' Check the URL and model ID.'))
    : t('未保存。请检查本机存储、HTTPS 地址、密钥和模型名称。', 'Not saved. Check device storage, HTTPS address, key and model names.')}</p>}
  {save.isSuccess && <p role="status">{save.variables.kind === 'remove' ? t('已移除服务。','Provider removed.')
    : save.variables.kind === 'activate' ? t('已切换服务。','Provider switched.')
    : save.variables.kind === 'probe' ? t('连接成功。保存后生效。','Connected. Save to activate.')
    : t('连接成功，已保存。', 'Connected and saved.')}</p>}
  <fieldset disabled={save.isPending}>
    <Backups models={models} providers={providers} changed={save.reset} />
  </fieldset>
  </form>
}

function BackupFields({ provider, model, providers }: { provider: string; model: string; providers?: string[] }) {
  const { t } = useLanguage()
  const [url, setURL] = useState(provider)
  const [name, setName] = useState(model)
  return <>
    {!providers && <Preset backup address={url} choose={(address, id) => { setURL(address); setName(id) }} />}
    <div className="om-preferences">
      <label>{t('备用地址', 'Backup URL')}
        {providers ? <Combobox autoFocus={!provider} required name="backupURL" defaultValue={provider}
          options={[{value:'',label:t('选择服务','Select provider')}, ...providers.map(endpoint => ({value:endpoint,label:endpoint}))]} /> : <input type="url" name="backupURL" autoFocus={!provider} required value={url}
          onChange={event => setURL(event.currentTarget.value)} />}
      </label>
      <label>{t('模型名称', 'Model name')}<input name="backupModel" pattern="\S+" required maxLength={200}
        value={name} onChange={event => setName(event.currentTarget.value)} /></label>
      {!providers && <label>{t('备用密钥', 'Backup key')}
        <input key={url} name="backupKey" type="password" autoComplete="new-password" placeholder={t('可选', 'Optional')} />
      </label>}
    </div>
  </>
}

function Backups({ models, providers, changed }: Pick<Middleware, 'models' | 'providers'> & { changed: () => void }) {
  const { t } = useLanguage()
  const [rows, setRows] = useState(() => (models?.backups ?? []).map(b => ({ ...b, id: crypto.randomUUID() })))
  const add = useRef<HTMLButtonElement>(null)
  function move(index: number, offset: number, trigger: HTMLButtonElement) {
    const next = rows.slice()
    const [row] = next.splice(index, 1)
    if (offset) next.splice(index + offset, 0, row)
    flushSync(() => setRows(next))
    changed()
    if (!offset) add.current!.focus()
    else if (trigger.disabled) trigger.parentElement!.querySelector<HTMLButtonElement>('button:enabled')!.focus()
    else trigger.focus()
  }
  return <section className="vf-backups">
    <div className="om-setting-rows">
      <label>{t('推理耗尽额度时', 'When reasoning uses all output tokens')}
        <Combobox name="recovery" defaultValue={models?.recovery ?? 'prompt'} options={[
          {value:'prompt',label:t('提示直接作答，再试一次','Ask for a direct answer once')},
          {value:'stop',label:t('停止生成','Stop generating')},
          {value:'increase_output_budget',label:t('加倍额度，再试一次','Double the limit once')},
        ]} />
      </label>
    </div>
    <div className="om-section-header">
      <h2>{t('备用模型', 'Backup models')} <span>{rows.length}/4</span></h2>
      <button type="button" ref={add} disabled={rows.length === 4} onClick={() => {
        setRows([...rows, { id: crypto.randomUUID(), provider: '', model: '' }])
        changed()
      }}><Plus aria-hidden/>{t('添加备用模型', 'Add backup model')}</button>
    </div>
    <p>{t('发送前可在预览里勾选备用模型。主模型尚未输出就失败时，按列表顺序重试。', 'Choose backups in the request preview. If the main model fails before answering, selected backups are tried in list order.')}</p>
    {rows.map(({ id, model, provider }, i) => <fieldset key={id}>
      <div className="om-section-header">
        <strong>{t('备用模型 ', 'Backup ')}{i + 1}</strong>
        <div className="flex gap-1">
          {([[-1, ArrowUp, t('上移备用模型 ' + (i + 1), 'Move backup ' + (i + 1) + ' up')],
             [1, ArrowDown, t('下移备用模型 ' + (i + 1), 'Move backup ' + (i + 1) + ' down')],
             [0, Trash2, t('移除备用模型 ', 'Remove backup ') + (i + 1)]] as const)
            .map(([offset, Icon, label]) => <button type="button" key={offset} aria-label={label} title={label}
              disabled={i + offset < 0 || i + offset >= rows.length} onClick={e => move(i, offset, e.currentTarget)}>
              <Icon size={16} aria-hidden />
            </button>)}
        </div>
      </div>
      <BackupFields provider={provider} model={model} providers={providers} />
    </fieldset>)}
  </section>
}

export function MiddlewareSettings({ space, catalog, page, openSettings }: {
  space?: string; catalog: Space[]; page: string; openSettings: OpenSettings
}) {
  const { t, ui } = useLanguage()
  const remote = !!(server && space)
  const path = '/' + space + '/middleware'
  const cache = useQueryClient()
  const form = useRef<HTMLFormElement>(null)
  const [adding, setAdding] = useState(false)
  const cards = useQuery({queryKey:['provider-cards'], queryFn:providerCards, networkMode:'always',
    enabled:page === 'models' && !remote && localSettings().editable})
  const query = useQuery<Middleware>({
    queryKey: ['middleware', space],
    queryFn: () => remote ? request<Middleware>(path) : localSettings(),
  })
  const [selection, setSelection] = useState(() => catalog.length === 1 ? catalog[0].id : '')
  const indexSpace = space ?? (page === 'retrieval' ? catalog.find(item => item.id === selection)?.id : undefined)
  const index = useQuery({
    enabled: !!indexSpace, queryKey: ['retrieval', indexSpace], queryFn: () => request<Retrieval>('/' + indexSpace + '/retrieval'), gcTime: 0,
  })
  const save = useMutation({
    networkMode: 'always',
    gcTime: 0,
    mutationFn: async (action: ServiceAction) => {
      if (action.kind === 'remove') return removeProvider(action.revision)
      if (action.kind === 'activate') return activateProvider(action.revision)
      const {available} = action
      const data = new FormData(form.current!)
      const field = (id: string) => String(data.get(id)).trim()
      const urls = data.getAll('backupURL')
      const models = {
        main: field('main'), task: field('task'), embedding: field('embedding') || null,
        ...(!remote && available.length && { available }),
        web_search: data.has('web_search'),
        recovery: field('recovery') as Models['recovery'],
        backups: data.getAll('backupModel').map((model, i) => ({ provider: String(urls[i]), model: String(model) })),
      } satisfies Models
      if (remote) await request(path, 'PUT', models)
      else await configureProvider(field('address'), field('secret'), models, data.getAll('backupKey').map(String),
        field('serviceName'), adding, action.kind === 'probe')
    },
    onSuccess: async (_, action) => {
      if (action.kind === 'probe') return
      setAdding(false)
      form.current?.querySelectorAll<HTMLInputElement>('input[name=secret],input[name=backupKey]').forEach(input => { input.value = '' })
      if (!remote) await cache.invalidateQueries({queryKey:['provider-cards']})
      await cache.invalidateQueries({ queryKey: ['middleware'] })
      await cache.invalidateQueries({ queryKey: ['retrieval'] })
      await cache.invalidateQueries({ queryKey: ['space'] })
    },
  })
  if (query.isPending) return <p>{t('检查能力中…', 'Checking capabilities…')}</p>
  if (query.isError) return <p role="alert">{t('无法读取配置。', 'Cannot load settings.')} <button onClick={() => query.refetch()}>{t('重试', 'Retry')}</button></p>
  const { provider, models, editable } = query.data
  const current = cards.data?.find(card => card.active)
  const readiness = { ...query.data.readiness }
  if (index.data?.active.provider === 'openai' || index.data?.active.backend === 'qdrant')
    readiness.vector = index.data.index_health === 'ready' ? 'ready' : 'local_fallback'
  const blocked = Object.values(readiness).filter(item => item === 'blocked').length
  return (
    <>
      {page === 'general' && <button className="om-readiness-link" onClick={() => openSettings('readiness')}>
        {t('服务状态', 'Service status')}
        <span className={'om-badge om-badge-' + (blocked ? 'warn' : 'ok')}>
          {blocked ? t(`${blocked} 项未就绪`, `${blocked} blocked`) : t('可用', 'Available')}
        </span>
        <ChevronRight aria-hidden/>
      </button>}
      <div className="om-models" hidden={page !== 'models'}>
        {remote && <div className="om-section-header">
          <p>{t('服务器管理密钥', 'Hub-managed credentials')} · {provider || t('尚未配置', 'Not configured')}</p>
          <a className="om-setup-guide" href={setupGuide + '#hub'} target="_blank" rel="noreferrer">
            {t('服务器指南', 'Hub guide')}<ExternalLink aria-hidden />
          </a>
        </div>}
        {!remote && !editable && <a className="om-setup-guide" href={setupGuide + '#device'} target="_blank" rel="noreferrer">
          {t('恢复本机存储后即可保存模型', 'Restore local storage to save models')}<ExternalLink aria-hidden />
        </a>}
        {!editable && models && <p>{models.main} / {models.task}</p>}
        {!remote && cards.isError && <p role="alert">{t('无法读取本机服务列表。','Could not load local providers.')}
          <button type="button" onClick={() => cards.refetch()}>{t('重试','Retry')}</button>
        </p>}
        {!remote && cards.data && <ServiceCards cards={cards.data} change={save} adding={adding} edit={add => {
          flushSync(() => { setAdding(add); save.reset() })
          form.current!.querySelector<HTMLInputElement>('input[name=serviceName]')!.focus()
        }}/>}
        {editable && <ModelForm key={JSON.stringify([space, provider, models, adding, current?.revision])} ref={form}
          settings={adding ? {...query.data,provider:null,models:null} : query.data}
          adding={adding} name={adding ? '' : current?.name}
          hubPath={remote ? path : undefined} active={page === 'models'} save={save} />}
      </div>
      <div className="om-models" hidden={page !== 'retrieval' && !(space && page === 'models')}>
        {page === 'retrieval' && <>
          {!space && (catalog.length ? <div className="om-setting-rows">
            <label>{t('检索空间', 'Search space')}
              <Combobox value={indexSpace ?? ''} onChange={setSelection} options={[
                {value:'', label:t('选择学习空间','Choose a space')},
                ...catalog.map(({id,subject,chapter}) => ({value:id,label:subject+' · '+lessonText(id,ui)(chapter)})),
              ]} />
            </label>
          </div> : <p>{t('先在首页新建学习空间，再为它选择向量数据库。', 'Create a space on Home to choose its vector database.')}</p>)}
          <p>{server
            ? t('每个空间独立建索引。可使用服务器的 pgvector 或已配置的 Qdrant。', 'Each space has its own index. Use pgvector or Qdrant configured on your hub.')
            : t('每个空间独立建索引。默认保存在本机 SQLite，也可连接 Qdrant。', 'Each space has its own index. Use local SQLite by default or connect to Qdrant.')}</p>
        </>}
        {indexSpace && (index.isError ? <p role="alert">
          {t('无法读取索引。', 'Cannot read the index.')} <button onClick={() => index.refetch()}>{t('重试', 'Retry')}</button>
        </p> : index.isPending ? <p role="status">{t('读取索引中…', 'Loading index…')}</p>
          : <RetrievalSettings key={indexSpace} space={indexSpace} data={index.data} />)}
        {page === 'retrieval' && index.isSuccess && !index.data.external && (editable && (!server || remote)
          ? <button className="om-setup-guide" onClick={() => openSettings('models', t('嵌入模型', 'Embedding model'))}>
            {t('设置嵌入模型', 'Set up an embedding model')}<ChevronRight aria-hidden />
          </button>
          : server && <p>{t('请在服务器上配置嵌入模型。', 'Configure an embedding model on the hub.')}</p>)}
      </div>
      {!server && <div hidden={page !== 'models'}><DeviceUsage /></div>}
      {page === 'readiness' && <ReadinessMatrix check={async id => {
        if (id === 'vector' && indexSpace) await index.refetch({throwOnError: true})
        else await query.refetch({throwOnError: true})
      }} readiness={readiness} audio_languages={query.data.audio_languages}
        editable={editable} remote={remote} hasIndex={!!index.data?.external} openSettings={openSettings} />}
    </>
  )
}
