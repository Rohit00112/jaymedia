import { registerHooks } from 'node:module';
import { existsSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(__dirname, '..');

function resolveTsTarget(candidate) {
  const attempts = [
    candidate,
    `${candidate}.ts`,
    `${candidate}.tsx`,
    resolve(candidate, 'index.ts'),
    resolve(candidate, 'index.tsx'),
  ];
  for (const item of attempts) {
    if (existsSync(item) && statSync(item).isFile()) {
      return pathToFileURL(item).href;
    }
  }
  return null;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@/')) {
      const target = resolve(projectRoot, 'src', specifier.slice(2));
      const resolvedUrl = resolveTsTarget(target);
      if (resolvedUrl) {
        return { url: resolvedUrl, shortCircuit: true };
      }
    }
    if (specifier.startsWith('.') && context.parentURL?.startsWith('file://')) {
      const parentPath = fileURLToPath(context.parentURL);
      const target = resolve(dirname(parentPath), specifier);
      const resolvedUrl = resolveTsTarget(target);
      if (resolvedUrl) {
        return { url: resolvedUrl, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
});
