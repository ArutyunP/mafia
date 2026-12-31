import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const server = await createServer({
  root: fileURLToPath(new URL('../', import.meta.url)),
  server: { middlewareMode: true }, appType: 'custom',
});
try {
  const { RolePortrait } = await server.ssrLoadModule('/src/components/RolePortrait.tsx');
  const directory = new URL('../public/portrait-preview/', import.meta.url);
  await mkdir(directory, { recursive: true });
  for (const variant of ['woman', 'man']) {
    const svg = renderToStaticMarkup(createElement(RolePortrait, { role: 'sheriff', variant }));
    await writeFile(new URL(`sheriff-${variant}.svg`, directory), svg);
  }
} finally {
  await server.close();
}
