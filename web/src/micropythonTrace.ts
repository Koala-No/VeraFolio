import type { Translate } from './language'
import type { Frame } from './offlineTrace'
import type { Outcome, Program } from './micropython.worker'

export async function micropythonTrace(source: string, input: number[], t: Translate): Promise<Frame[]> {
  const worker = new Worker(new URL('./micropython.worker.ts', import.meta.url), { type: 'module' })
  const errors = {
    runtime: t('内置解释器载入或运行失败，请检查离线资源并重试。', 'MicroPython failed to load or run. Check offline resources and retry.'),
    access: t('内置解释器无法访问文件、网络或 JavaScript。', 'No access to files, networks or JavaScript in this interpreter.'),
    output: t('输出超过 16 KiB，请减少打印内容。', 'Output exceeds 16 KiB. Print less data.'),
  }
  let timeout: number
  try {
    const result = await new Promise<Outcome>((resolve, reject) => {
      timeout = window.setTimeout(() => reject(new Error(t('运行超时，请检查循环，限时 3 秒。', 'Time limit of 3 seconds exceeded. Check loops.'))), 3000)
      worker.onmessage = ({ data }: MessageEvent<Outcome>) => resolve(data)
      worker.onerror = () => reject(new Error(errors.runtime))
      worker.postMessage({ source, input } satisfies Program)
    })
    if ('failure' in result) throw new Error(result.failure === 'python' ? result.detail : errors[result.failure])
    return [{ step: 1, line: 0, event: 'output', stdout: result.stdout,
      stack_vars: {}, array_slots: {}, pointer_edges: {}, heap_nodes: {} }]
  } finally {
    window.clearTimeout(timeout!)
    worker.terminate()
  }
}
