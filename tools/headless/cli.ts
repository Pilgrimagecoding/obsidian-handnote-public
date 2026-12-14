import { parseArgs } from 'node:util';
import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import { check, message, NoteError, Vault } from './vault';
import { info, objects, readNote, type Region } from './core';
import { regions, render } from './render';
import type { Input } from './paint';

async function main() {
  const { positionals, values: args } = parseArgs({
    allowPositionals: true,
    options: {
      page: {type:'string'}, output:{type:'string'}, scale:{type:'string'}, bbox:{type:'string'},
      background:{type:'string'}, layer:{type:'string'}, offset:{type:'string'}, limit:{type:'string'}, revision:{type:'string'},
      strokes:{type:'boolean'}, raw:{type:'boolean'}, region:{type:'string'},
    },
  });
  const [cmd, file] = positionals;
  check(positionals.length === 2 && ['inspect','pages','extract','regions','render','render-region'].includes(cmd),
    'Usage: cli.js inspect|pages|extract|regions|render|render-region FILE [--page N] [--bbox x,y,w,h | --region r1 --revision HASH] [--output FILE.png]');
  const page = Number(args.page ?? 1), offset = Number(args.offset ?? 0), limit = Number(args.limit ?? 100);
  check(Number.isInteger(offset) && offset >= 0 && Number.isInteger(limit) && limit >= 1 && limit <= 200, 'Invalid offset or limit (1..200).');
  const bbox = args.bbox?.split(',').map(Number) as Region | undefined;
  if (bbox) check(bbox.length === 4 && bbox.every(Number.isFinite) && bbox[2] > 0 && bbox[3] > 0, 'Invalid bbox.');
  check(args.region === undefined || cmd === 'render-region' && args.region && !bbox, 'Use --region only with render-region and omit --bbox.');
  const note = await readNote(await Vault.at(path.dirname(path.resolve(file))), path.basename(file), args.revision);
  if (cmd === 'inspect' || cmd === 'pages') return info(note, offset, limit);
  if (cmd === 'extract') return objects(note, page, { offset, limit, bbox, strokes: args.strokes, raw: args.raw });
  if (cmd === 'regions') return regions(note, page);
  check(args.output && /\.png$/i.test(args.output), 'Specify a new --output file.png.');
  check(cmd === 'render-region' ? bbox || args.region : !bbox, 'Use --bbox or --region with render-region.');
  const result = await render(note, page, { scale: args.scale === undefined ? undefined : Number(args.scale),
    bbox, regionId:args.region, revision:args.revision, background: args.background as Input['background'],
    layer:args.layer as 'combined'|'pdf'|'ink'|undefined });
  try {
    await writeFile(args.output, Buffer.from(result.data, 'base64'), { flag: 'wx' });
  } catch { throw new NoteError('Cannot create output. Use a new, writable file name.'); }
  return { ...result.meta, output: args.output };
}

main().then(result => console.log(JSON.stringify(result))).catch(error => {
  const usage = String(error.code).startsWith('ERR_PARSE_ARGS');
  console.error(JSON.stringify({ error: usage ? 'Invalid CLI arguments.' : message(error) }));
  process.exitCode = usage ? 2 : 1;
});
