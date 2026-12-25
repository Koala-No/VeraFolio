import { open } from '@tauri-apps/plugin-dialog'
import { readDir, readFile, stat } from '@tauri-apps/plugin-fs'

export async function pickBank(title: string) {
  const root = await open({ title, directory: true, recursive: true })
  if (!root) return
  const files: File[] = []
  const folders = ['']
  let remaining = 256 * 1024 * 1024
  let entries = 0
  while (folders.length) {
    const prefix = folders.pop()!
    for (const entry of await readDir(root + '/' + prefix)) {
      if (++entries > 50000) throw new Error('Too many entries')
      if (entry.isSymlink || entry.name.startsWith('.')) continue
      const path = prefix + entry.name
      if (entry.isDirectory) folders.push(path + '/')
      if (!entry.isFile || !/(?:^|[-/])q\d+\.md$|\.(?:png|jpe?g|gif|webp|bmp)$/i.test(path)) continue
      const full = root + '/' + path
      if ((await stat(full)).size > remaining) throw new Error('Bank too large')
      const bytes = await readFile(full)
      remaining -= bytes.length
      if (remaining < 0) throw new Error('Bank too large')
      const file = new File([bytes.slice()], entry.name)
      Object.defineProperty(file, 'webkitRelativePath', {value: root.split('/').pop() + '/' + path})
      files.push(file)
    }
  }
  return files
}
