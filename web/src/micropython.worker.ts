import wasmURL from '@micropython/micropython-webassembly-pyscript/micropython.wasm?url'

type Runtime = {
  memory: WebAssembly.Memory
  __wasm_call_ctors(): void
  __indirect_function_table: WebAssembly.Table
  emscripten_stack_get_current(): number
  _emscripten_stack_restore(address: number): void
  setThrew(threw: number, value: number): void
  malloc(size: number): number
  mp_js_init(stack: number, heap: number): void
  mp_js_do_exec(source: number, length: number, result: number): void
}

export type Program = { source: string, input: number[] }
export type Outcome = { stdout: string } | { failure: 'access' | 'output' | 'runtime' } | { failure: 'python', detail: string }

const jump = Symbol()
const denied = Symbol()
const overflow = Symbol()

function execute(module: WebAssembly.Module, { source, input }: Program): Outcome {
  const output = new Uint8Array(16384)
  const decode = new TextDecoder()
  let used = 0
  // The Emscripten ABI uses setjmp/longjmp to unwind Python exceptions.
  function invoke(index: number, ...args: number[]) {
    const saved = vm.emscripten_stack_get_current()
    try {
      return vm.__indirect_function_table.get(index)(...args)
    } catch (error) {
      if (error !== jump) throw error
      vm._emscripten_stack_restore(saved)
      vm.setThrew(1, 0)
    }
  }
  function write(fd: number, vectors: number, count: number, written: number) {
    if (fd !== 1 && fd !== 2) throw denied
    const buffer = vm.memory.buffer
    const spans = new Uint32Array(buffer, vectors, 2 * count)
    const start = used
    for (let i = 0; i < spans.length; i += 2) {
      const size = spans[i + 1]
      if (used + size > output.length) throw overflow
      output.set(new Uint8Array(buffer, spans[i], size), used)
      used += size
    }
    new Uint32Array(buffer, written, 1)[0] = used - start
    return 0
  }
  // Instantiate the binary alone. Never register the package's JS proxy or virtual filesystem.
  const imports: WebAssembly.Imports = {
    env: { _emscripten_throw_longjmp: () => { throw jump }, emscripten_resize_heap: () => 0 },
    wasi_snapshot_preview1: { fd_write: write },
  }
  for (const { module: namespace, name } of WebAssembly.Module.imports(module))
    imports[namespace][name] ??= /^invoke_[iv]i*$/.test(name) ? invoke : () => { throw denied }

  const vm = new WebAssembly.Instance(module, imports).exports as unknown as Runtime
  vm.__wasm_call_ctors()
  vm.mp_js_init(4096, 512 * 1024)
  const result = vm.malloc(12)
  // Execute setup separately so Python tracebacks use the editor's line numbers.
  const setup = `_numbers = iter(${JSON.stringify(input)})
def input(prompt=''):
    if prompt:
        print(prompt, end='')
    try:
        return str(next(_numbers))
    except StopIteration:
        raise EOFError('Missing integer input')`
  for (const text of [setup, source]) {
    const bytes = new TextEncoder().encode(text)
    const address = vm.malloc(bytes.length + 1)
    new Uint8Array(vm.memory.buffer, address, bytes.length + 1).set(bytes)
    vm.mp_js_do_exec(address, bytes.length, result)
    const [kind, length, pointer] = new Int32Array(vm.memory.buffer, result, 3)
    if (kind === -1) {
      if (length > output.length) throw overflow
      const detail = decode.decode(new Uint8Array(vm.memory.buffer, pointer, length)).split('\x04').at(-1)!
      return { failure: 'python', detail }
    }
  }
  return { stdout: decode.decode(output.subarray(0, used)) }
}

onmessage = async ({ data }: MessageEvent<Program>) => {
  let result: Outcome
  try {
    const response = await fetch(wasmURL)
    if (!response.ok) { postMessage({ failure: 'runtime' }); return }
    result = execute(await WebAssembly.compile(await response.arrayBuffer()), data)
  } catch (error) {
    if (error === denied) result = { failure: 'access' }
    else if (error === overflow) result = { failure: 'output' }
    else if (error instanceof TypeError || error instanceof WebAssembly.CompileError ||
      error instanceof WebAssembly.RuntimeError || error instanceof WebAssembly.LinkError || error instanceof RangeError)
      result = { failure: 'runtime' }
    else throw error
  }
  postMessage(result)
}
