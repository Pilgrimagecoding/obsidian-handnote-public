import { build } from 'esbuild';
import { readFile, writeFile, copyFile, cp, mkdir } from 'node:fs/promises';

async function checkedBuild(options) {
  const result=await build({...options,metafile:true,write:false});
  for(const input of Object.keys(result.metafile.inputs)) {
    if(input.startsWith('../../') && !/^\.\.\/\.\.\/src\/(document|inkmd|rendering|storage|mindmap|utils|ink)\//.test(input))
      throw Error('Review shared input: '+input);
    if (/(^|\/)(private|edition|local|plugin|recognition|providers)(\/|$)/i.test(input))
      throw Error('Unexpected plugin input: '+input);
  }
  for(const file of result.outputFiles) await writeFile(file.path,file.contents);
}

await mkdir('dist',{recursive:true});
await checkedBuild({
  entryPoints: ['cli.ts', 'server.ts'], outdir: 'dist', platform: 'node',
  format: 'esm', bundle: true, packages: 'external', target: 'node22',
});
await checkedBuild({
  entryPoints: ['paint.ts'], outfile: 'dist/paint.js', bundle: true,
  // Resolve the literal import to the pinned file served by the offline PDF route.
  alias: { 'pdfjs-dist': '/pdf.min.mjs' }, external: ['/pdf.min.mjs'],
  format: 'iife', globalName: 'handnote', platform: 'browser', target: 'es2022',
});
// Only local, pinned fonts. The renderer is completely offline.
const dir = 'node_modules/katex/dist/';
let css = await readFile(dir + 'katex.min.css', 'utf8');
for (const [token, name] of css.matchAll(/url\((fonts\/[\w.-]+\.woff2)\)[^;}]+/g)) {
  const bytes = await readFile(dir + name);
  css = css.replace(token, 'url(data:font/woff2;base64,' + bytes.toString('base64') + ') format("woff2")');
}
// The native item supplies the math size. Override the KaTeX default only in the standalone renderer.
await writeFile('dist/math.css', css + '\n.katex { font-size: 1em; }\n');
await writeFile('dist/KATEX-LICENSE.txt', await readFile('node_modules/katex/LICENSE'));
await copyFile('../../LICENSE','LICENSE');
const pdf = 'node_modules/pdfjs-dist/';
await mkdir('dist/pdf',{recursive:true});
for (const file of ['pdf.min.mjs','pdf.worker.min.mjs'])
  await copyFile(pdf+'build/'+file,'dist/pdf/'+file);
for (const dir of ['cmaps','standard_fonts','wasm','iccs','LICENSE'])
  await cp(pdf+dir,'dist/pdf/'+dir,{recursive:true,filter:path=>!/quickjs/i.test(path)});
// Keep the lockfile's complete attribution inventory next to the local build.
const { packages } = JSON.parse(await readFile('package-lock.json', 'utf8'));
const notices = Object.entries(packages).filter(([name,pkg]) => name && (!pkg.dev || name==='node_modules/pdfjs-dist')).map(([name, pkg]) =>
  [name.split('node_modules/').pop(), pkg.version, pkg.license, pkg.resolved].join('\t'));
await writeFile('dist/dependencies.tsv', ['package\tversion\tlicense\ttarball', ...notices].join('\n') + '\n');
