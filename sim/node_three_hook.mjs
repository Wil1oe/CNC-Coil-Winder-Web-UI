// Lets Node resolve the bare specifier "three" to the vendored copy (browser uses an importmap).
import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(spec, ctx, next) {
  if (spec === 'three') return { url: ${JSON.stringify(new URL('./web/vendor/three/build/three.module.js', import.meta.url).href)}, shortCircuit: true };
  return next(spec, ctx);
}`));
