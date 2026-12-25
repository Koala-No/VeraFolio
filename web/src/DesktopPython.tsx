import { invoke } from '@tauri-apps/api/core'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type Translate, useLanguage } from './language'
import type { Frame } from './offlineTrace'

type Interpreter = [path: string, version: string] | null
type Selection = 'detect' | 'file' | 'folder' | 'clear'
const key = ['desktop-python']

function failure(code: unknown, t: Translate) {
  switch (code) {
    case 'missing': return t('未找到解释器。请手动选择解释器或改用内置 MicroPython。', 'No interpreter found. Select an interpreter or use built-in MicroPython.')
    case 'launch': return t('无法启动此解释器。请点「选择解释器」，手动选取 CPython 3.10 或更高版本。', 'Cannot start this interpreter. Use Select interpreter to choose CPython 3.10 or later.')
    case 'changed': return t('解释器已更换，请重新检测。', 'The interpreter has changed. Detect it again.')
    case 'timeout': return t('运行超过 3 秒，已停止。', 'Stopped after 3 seconds.')
    case 'settings': return t('无法读写本机解释器设置。', 'Could not access local interpreter settings.')
    case 'output': return t('无法读取执行轨迹。请检查解释器。', 'Cannot read the trace. Check the interpreter.')
    case 'limit': return t('源代码最多 8192 字节，输入最多 64 个整数。', 'Use up to 8192 source bytes and 64 integers.')
    default: throw code
  }
}

export function useDesktopPython(enabled: boolean, onChange?: () => void) {
  const { t, ui } = useLanguage()
  const client = useQueryClient()
  const environment = (action: Selection | 'current') =>
    invoke<Interpreter>('python_environment', { action, english: ui === 'en-US' })
  const current = useQuery({
    queryKey: key, queryFn: () => environment('current'), enabled,
    networkMode: 'always', retry: false, refetchOnWindowFocus: false,
  })
  const select = useMutation({
    mutationFn: (action: Selection) => environment(action),
    networkMode: 'always',
    onSuccess: value => {
      client.setQueryData(key, value)
      onChange?.()
    },
  })
  if (!enabled) return { blocked: false, controls: null }
  const busy = select.isPending || current.isPending
  const error: unknown = select.error ?? current.error
  const actions = [
    ['detect', t('自动检测', 'Detect Python')], ['folder', t('选择目录', 'Select folder')],
    ['file', t('选择解释器', 'Select interpreter')], ['clear', t('取消关联', 'Disconnect')],
  ] as const
  const controls = <div className="vf-python" role="group" aria-label={t('本机解释器', 'Local interpreter')}>
    <p role="status">{current.data
      ? <>CPython {current.data[1]}<br/><code dir="ltr">{current.data[0].replace(/^\\\\\?\\/, '')}</code></>
      : t('选择本机 CPython 3.10 或更高版本。路径仅保存在此设备。', 'Choose CPython 3.10 or newer. The path stays on this device.')}</p>
    {actions.map(([id, label]) => (id !== 'clear' || current.data) && <button type="button" key={id}
      disabled={busy} onClick={() => select.mutate(id)}>{label}</button>)}
    {error !== null && error !== 'cancelled' && <p role="alert">{failure(error, t)}</p>}
  </div>
  return { blocked: busy || current.isError || !current.data, controls }
}

export async function desktopTrace(source: string, inputs: number[], t: Translate) {
  const errors = {
    syntax: t('请检查语法。', 'Check the syntax.'),
    unsupported: t('教学模式只支持整数、列表、条件、循环和打印。', 'Use integers, lists, conditions, loops and print in teaching mode.'),
    limit: t('超出轨迹限制，请缩短循环或输出。', 'Trace too large. Shorten loops or output.'),
    input: t('整数输入不足。', 'Provide more integer input.'),
    arithmetic: t('请检查除数和数值范围。', 'Check divisors and integer range.'),
    index: t('数组下标越界。', 'Index out of bounds.'),
    name: t('请先为变量赋值。', 'Assign the variable before using it.'),
  }
  const reply = await invoke<{ frames: Frame[] } | {error: keyof typeof errors, line:number}>('python_trace', {source, inputs})
    .catch((code: unknown): never => { throw new Error(failure(code, t)) })
  if ('error' in reply) throw new Error(t(`第 ${reply.line} 行，`, `Line ${reply.line}, `) + errors[reply.error])
  return reply.frames
}
