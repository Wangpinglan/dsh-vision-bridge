/**
 * Minimal chainable Schema stub. `apply()` never validates its Config during
 * these tests, so every property access and call returns the same node.
 */
const node = new Proxy(function () {}, {
  get: () => node,
  apply: () => node,
})

export default node
