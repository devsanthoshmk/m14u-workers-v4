import { type newQuickJSWASMModuleFromVariant, shouldInterruptAfterDeadline } from 'quickjs-emscripten-core';
import type { Platform } from 'youtubei.js/web';

export function createPlayerEvaluator(load: () => ReturnType<typeof newQuickJSWASMModuleFromVariant>): typeof Platform.shim.eval {
  let engine: ReturnType<typeof load> | undefined;
  // No native bridge or host functions are exposed to upstream player code.
  return async (script, args) => {
    const vm = await (engine ??= load().catch((error) => { engine = undefined; throw error; }));
    return vm.evalCode(`${script.output}\n;` +
      `(() => { const args = ${JSON.stringify(args)}; return {` +
      `sig: typeof args.sig === 'string' ? exportedVars.sigFunction?.(args.sig) : undefined,` +
      `n: typeof args.n === 'string' ? exportedVars.nFunction?.(args.n) : undefined }; })()`, {
      memoryLimitBytes: 16 * 1024 * 1024,
      maxStackSizeBytes: 512 * 1024,
      shouldInterrupt: shouldInterruptAfterDeadline(Date.now() + 150),
    });
  };
}
