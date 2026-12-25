import { Combobox } from './Popover'
import { Cloud } from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Fragment, useRef, useState } from 'react'
import { useLanguage } from './language'
import { jianguoyunEndpoint } from './jianguoyun'
import { endpointURL } from './providers'
import { configure, JianguoyunListLimitError, nextcloudFolder, readTarget } from './storageSync'
import { returnAfterSync, setSyncState, useSyncBadge } from './syncStatus'

type Preset = 'WebDAV' | 'Jianguoyun' | 'Nextcloud' | 'S3' | 'R2'

const accountID = /[a-f0-9]{32}/
const bucketName = /[a-z0-9][a-z0-9\-]{1,61}[a-z0-9]/
const r2URL = new RegExp('^https://('+accountID.source+')\\.r2\\.cloudflarestorage\\.com/('+bucketName.source+')$')

function nextcloudURL(address:string) {
  try {
    const url = endpointURL(address)+'/VeraFolio'
    return nextcloudFolder.test(url) ? url : ''
  } catch (error) {
    if (!(error instanceof TypeError)) throw error
    return ''
  }
}

function StorageFields({saved}: {saved:Awaited<ReturnType<typeof readTarget>> | null}) {
  const {t} = useLanguage()
  const cloud = saved?.kind === 'WebDAV' && nextcloudFolder.exec(saved.endpoint)
  const r2 = saved?.kind === 'S3' && saved.region === 'auto' && r2URL.exec(saved.endpoint)
  const initial = cloud ? 'Nextcloud' : r2 ? 'R2'
    : saved?.kind === 'WebDAV' && saved.endpoint === jianguoyunEndpoint ? 'Jianguoyun' : saved?.kind ?? 'WebDAV'
  const [preset,setPreset] = useState<Preset>(initial)
  const [address,setAddress] = useState(cloud ? cloud[1] : r2 ? r2[1] : saved?.endpoint ?? '')
  const [bucket,setBucket] = useState(r2 ? r2[2] : '')
  const [region,setRegion] = useState(saved?.kind === 'S3' ? saved.region : 'auto')
  const s3 = preset === 'S3' || preset === 'R2'
  const choices: [Preset,string][] = s3
    ? [['S3',t('自定义','Custom')],['R2','Cloudflare R2']]
    : [['WebDAV',t('自定义','Custom')],['Jianguoyun',t('坚果云','Jianguoyun')],['Nextcloud','Nextcloud']]
  function choose(next:Preset) {
    if (next === preset) return
    setPreset(next)
    setAddress('')
    setBucket('')
    setRegion('auto')
  }
  const r2Endpoint = 'https://'+address+'.r2.cloudflarestorage.com/'+bucket
  const endpoint = preset === 'Jianguoyun' ? jianguoyunEndpoint
    : preset === 'Nextcloud' ? nextcloudURL(address)
    : preset === 'R2' ? (r2URL.test(r2Endpoint) ? r2Endpoint : '')
    : address
  const addressError = preset === 'Nextcloud' && address && !endpoint
    ? t('请粘贴以 /remote.php/dav/files/用户ID/ 结尾的 HTTPS 地址。','Paste the HTTPS URL ending in /remote.php/dav/files/USER_ID/.') : ''
  const custom = preset === 'WebDAV' || preset === 'S3'
  const instructions = {
    WebDAV: t('先建一个专用文件夹，再填它的 HTTPS 地址。群晖 NAS 的 WebDAV 默认使用 5006 端口。',
      'Create a dedicated folder and enter its HTTPS URL. Synology NAS uses port 5006 for WebDAV by default.'),
    Jianguoyun: t('在坚果云「账户信息 → 安全选项 → 第三方应用管理」生成应用密码。',
      'Create an app password in Jianguoyun under Account info → Security → Third-party apps.'),
    Nextcloud: t('从 Nextcloud「文件设置」复制 WebDAV 地址，在「个人设置 → 安全」生成应用密码。知隅会创建 VeraFolio 文件夹。',
      'Copy the WebDAV URL from Files settings and create an app password under Personal settings → Security. VeraFolio creates its own folder.'),
    S3: t('填写专用存储桶的 HTTPS 地址和签名区域。密钥需能列出、读写和删除桶内对象。',
      'Enter the HTTPS URL and signing region of a dedicated bucket. The keys need permission to list, read, write and delete objects.'),
    R2: t('在 Cloudflare R2 建一个专用桶，创建只对该桶有对象读写权限的 API 令牌，使用生成的两项密钥。',
      'Create a dedicated R2 bucket and a token with Object Read & Write for that bucket. Use the two keys it generates.'),
  }
  return <div className="om-preferences">
    <label>{t('存储类型','Storage type')}
      <Combobox value={s3 ? 'S3' : 'WebDAV'} onChange={value => choose(value === 'S3' ? 'S3' : 'WebDAV')}
        options={[{value:'WebDAV',label:'WebDAV'},{value:'S3',label:'S3 / Cloudflare R2'}]} />
    </label>
    <div className="flex gap-1 flex-wrap self-end" role="group" aria-label={t('存储服务','Storage provider')}>
      {choices.map(([id,label]) => <button type="button" key={id} aria-pressed={id === preset}
        className={id === preset ? 'om-settings-submit' : undefined} onClick={() => choose(id)}>{label}</button>)}
    </div>
    {preset === 'Nextcloud' && <label className="om-wide">{t('Nextcloud WebDAV 地址','Nextcloud WebDAV URL')}
      <input required inputMode="url" value={address} placeholder={t('从文件设置复制的 HTTPS 地址','HTTPS URL from Files settings')}
        ref={input => input?.setCustomValidity(addressError)} aria-invalid={!!addressError}
        aria-describedby={addressError ? 'storage-error' : 'storage-help'} onChange={e => setAddress(e.target.value.trim())} />
    </label>}
    {addressError && <p className="om-wide" role="alert" id="storage-error">{addressError}</p>}
    {preset === 'R2' && <>
      <label>Cloudflare Account ID
        <input required value={address} pattern={accountID.source} title={t('32 位十六进制账户 ID','32 hexadecimal characters')}
          onChange={e => setAddress(e.target.value.trim().toLowerCase())}/>
      </label>
      <label>{t('存储桶名称','Bucket name')}
        <input required value={bucket} pattern={bucketName.source} placeholder="verafolio"
          title={t('3 到 63 个小写字母、数字或连字符，首尾不能是连字符。','Use 3 to 63 lowercase letters, digits and internal hyphens.')}
          onChange={e => setBucket(e.target.value.trim())}/>
      </label>
    </>}
    <label className={preset === 'S3' ? undefined : 'om-wide'}>{t('存储地址','Storage URL')}
      <input required={custom} readOnly={!custom} name="endpoint" inputMode="url" value={endpoint}
        onChange={e => setAddress(e.target.value)}/>
    </label>
    {s3 && <label>{t('区域','Region')}
      <input name="region" required={preset === 'S3'} readOnly={preset === 'R2'} value={region}
        onChange={e => setRegion(e.target.value)}/>
    </label>}
    <p className="om-wide" id="storage-help">{instructions[preset]}</p>
    <Fragment key={JSON.stringify([preset,address,bucket,region])}>
      <label>{s3 ? 'Access Key ID' : preset === 'Jianguoyun' ? t('坚果云账号','Jianguoyun account') : t('WebDAV 用户名','WebDAV username')}
        <input required name="account"/></label>
      <label>{s3 ? 'Secret Access Key' : t('应用密码','App password')}
        <input required name="secret" type="password" autoComplete="new-password" aria-describedby="storage-help"/></label>
    </Fragment>
    <p className="om-wide">{preset === 'Jianguoyun' ? t('Windows 和 Android 直连坚果云。本机开发网页由 Vite 转发，静态网页需坚果云允许跨域请求（CORS）。',
      'Windows and Android connect directly. Vite relays requests on localhost. Static sites need Jianguoyun to allow CORS.')
      : t('网页端需要存储服务允许跨域请求（CORS）。','The storage service must allow CORS for the web app.')}
      {t('检查只读写测试文件。',' The check uses a test file only.')}</p>
  </div>
}

export function StorageSettings() {
  const {t} = useLanguage()
  const badge = useSyncBadge(t)
  const client = useQueryClient()
  const saved = useQuery({queryKey:['sync-target'],queryFn:async () => (await readTarget()) ?? null,networkMode:'always'})
  const form = useRef<HTMLFormElement>(null)
  const operation = useMutation({
    networkMode:'always',gcTime:0,
    mutationFn:async (action:'save'|'remove'|'sync') => {
      if (action === 'sync') {
        const {localRequest} = await import('./localVault')
        await localRequest('/sync','POST',{revision:saved.data!.revision})
        await returnAfterSync()
        return
      }
      if (action === 'remove') return configure(null)
      const fields = new FormData(form.current!)
      await configure({...(fields.has('region') ? {kind:'S3',region:String(fields.get('region')).trim()} : {kind:'WebDAV'}),
        endpoint:String(fields.get('endpoint')).trim(),
        account:String(fields.get('account')).trim(), secret:String(fields.get('secret'))})
    },
    onError:async (_,action) => {
      if (action === 'sync') {
        const current = await saved.refetch()
        setSyncState(current.data ? 'failed' : null)
        await client.invalidateQueries({queryKey:['middleware']})
      }
    },
    onSuccess:async () => {
      await saved.refetch()
      await client.invalidateQueries({queryKey:['middleware']})
    },
  })
  if (saved.isPending) return null
  if (saved.isError) return <p role="alert">{t('无法读取同步设置。','Cannot read sync settings.')}</p>
  return <details name="settings-sync" className="om-connection">
    <summary><Cloud aria-hidden/><span>WebDAV / S3</span>
      {saved.data && <span className={badge.tone} role="status">{badge.label}</span>}
    </summary>
    <form ref={form} autoComplete="off" onSubmit={e => {e.preventDefault();operation.mutate('save')}}>
      <fieldset disabled={operation.isPending}>
        {saved.data && <>
          <p>{t('与以下地址合并全部空间的原文件、学习记录和删除操作。','Merge originals, study records and deletions across all spaces with ')}
            {saved.data.endpoint}</p>
          <button type="button" className="om-settings-submit" onClick={() => operation.mutate('sync')}>
            {operation.isPending && operation.variables === 'sync' ? t('同步中…','Syncing…') : t('立即同步','Sync now')}
          </button>
        </>}
        <StorageFields key={saved.data?.revision} saved={saved.data}/>
        <div className="flex gap-2 flex-wrap">
          <button className="om-settings-submit">{operation.isPending && operation.variables === 'save'
            ? t('正在检查…','Checking…') : t('检查读写并保存','Check access and save')}</button>
          {saved.data && <button type="button" onClick={() => operation.mutate('remove')}>
            {t('移除本机同步配置','Forget on this device')}</button>}
        </div>
        {operation.isError && <p role="alert">{operation.error instanceof JianguoyunListLimitError
          ? t('坚果云目录达到单次列出 750 项的上限，已停止同步。请用离线归档转移资料。',
            'Jianguoyun returned its limit of 750 entries. Sync stopped. Use an offline archive to transfer your data.')
          : operation.variables === 'sync'
          ? t('同步未完成。请核对当前地址、文件完整性、网络和权限后重试。','Check the current URL, file integrity, network and access before retrying.')
          : t('读写检查失败。请核对地址、凭据、网络和 CORS 后重试。',
          'Access check failed. Check URL, credentials, network and CORS, then retry.')}</p>}
      </fieldset>
    </form>
  </details>
}
