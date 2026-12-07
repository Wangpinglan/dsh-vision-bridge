/**
 * Test-only ESM hooks: index.js imports two Host packages that are not
 * installed in the plugin checkout. The switch tests only exercise the
 * per-agent install/uninstall bookkeeping, so both are replaced by stubs.
 */
import { registerHooks } from 'node:module'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@deepseek-ai/dsh-llm') {
      return { url: new URL('./stub-llm.mjs', import.meta.url).href, shortCircuit: true }
    }
    if (specifier === '@deepseek-ai/schemastery') {
      return { url: new URL('./stub-schemastery.mjs', import.meta.url).href, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})
