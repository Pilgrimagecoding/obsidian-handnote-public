import { itemBounds, isLine, type Item } from '../../src/document/items';
import { mapLayout } from '../../src/mindmap/paint';
import { labelLayout, layoutText, arrowSize } from '../../src/rendering/items-paint';
import katex from 'katex';
import type { Page, PageBackground } from '../../src/document/model';
import { GeometryCache } from '../../src/document/geometry-cache';
import { paintPaper, paintBoardBackground, paintFrame, paintPageContent } from '../../src/rendering/paint';
import { registerAssets, setImageResolver, preloadImages, getImage } from '../../src/rendering/items-paint';
import { setMathEngine, renderFormula, formulaBoxSize, FORMULA_PAD } from '../../src/rendering/formula';
import type { Region } from './core';

export interface Input {
  page: Page;
  assets: Record<string, { mime: string; data: string }>;
  region: Region;
  scale: number;
  width: number;
  height: number;
  background: 'original' | 'light' | 'neutral' | 'ai';
  pdf?: { number:number; pages:number; size:number };
}

export async function render({ page, assets, region, scale, width, height, background, pdf }: Input) {
  const warnings = new Set<string>();
  setImageResolver(async url => {
    if (!/^data:image\/(png|jpeg|webp);base64,/.test(url)) throw Error();
    return url;
  });
  registerAssets(assets);
  await preloadImages(page);
  mathEngine();
  for (const it of page.items) {
    if (it.type === 'image' && !getImage(it.src)) throw Error('Image decode failed');
    if (it.type === 'formula' && !(await renderFormula(it.latex)).math)
      warnings.add('Unsupported formula displayed as source. Use get_objects for exact LaTeX.');
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  const [x, y, w, h] = region;
  const source = pdf ? await underlay(pdf,ctx,page,region,scale) : undefined;
  ctx.setTransform(scale, 0, 0, scale, -x * scale, -y * scale);
  const paper = (bg: PageBackground): PageBackground => background === 'original' ? bg : {
    ...bg, paper: background === 'neutral' ? '#e8e8e8' : '#ffffff',
    kind: background === 'light' ? bg.kind : 'blank',
  };
  page.background = paper(page.background);
  if (page.board) {
    paintBoardBackground(ctx, page.background, x, y, x + w, y + h, scale);
    for (const f of page.board.frames) {
      if (f.x + f.width < x || f.y + f.height < y || f.x > x + w || f.y > y + h) continue;
      paintFrame(ctx, { ...f, background: paper(f.background) }, scale, null);
    }
  } else {
    ctx.beginPath();
    ctx.rect(0, 0, page.width, page.height);
    ctx.clip();
    if (!pdf) paintPaper(ctx, page, scale);
  }
  // Use the full paths even on crowded boards. No preview simplification or upsampling.
  paintPageContent(ctx, page, new GeometryCache(), { clip: [x, y, x + w, y + h] });
  const data = canvas.toDataURL('image/png').split(',')[1];
  return { data, warnings: [...warnings], source };
}

async function underlay(pdf:NonNullable<Input['pdf']>,ctx:CanvasRenderingContext2D,page:Page,
  [x,y,w,h]:Region,scale:number) {
  const url = '/pdf.min.mjs';
  const lib:typeof import('pdfjs-dist') = await import(url);
  lib.GlobalWorkerOptions.workerSrc='/pdf.worker.min.mjs';
  const range = new lib.PDFDataRangeTransport(pdf.size,new Uint8Array(0));
  let rejectRange!:(reason:Error)=>void;
  const failure=new Promise<never>((_,reject)=>{rejectRange=reject;});
  const cancel=new AbortController();
  range.abort=()=>cancel.abort();
  let queue=Promise.resolve();
  range.requestDataRange=(begin,end)=>{
    queue=queue.then(async()=>{
      if (end-begin>32*1048576) throw Error('Oversized PDF request');
      const bytes=new Uint8Array(end-begin);
      for(let pos=begin;pos<end;pos+=1048576) {
        const next=Math.min(end,pos+1048576);
        const response=await fetch('/source.pdf?from='+pos+'&to='+next,{signal:cancel.signal});
        const part=new Uint8Array(await response.arrayBuffer());
        if(!response.ok || part.length!==next-pos) throw Error('Short PDF range');
        bytes.set(part,pos-begin);
      }
      range.onDataRange(begin,bytes);
    }).catch(rejectRange);
  };
  const task = lib.getDocument({range,disableAutoFetch:true,disableStream:true,rangeChunkSize:65536,
    maxImageSize:64000000,
    cMapUrl:'/cmaps/', cMapPacked:true, standardFontDataUrl:'/standard_fonts/', wasmUrl:'/wasm/',iccUrl:'/iccs/',
    enableXfa:false,stopAtErrors:true,canvasMaxAreaInBytes:64000000});
  try {
    const doc=await Promise.race([task.promise,failure]);
    if (doc.numPages !== pdf.pages) throw Error('Page mismatch');
    const sheet=await Promise.race([doc.getPage(pdf.number),failure]);
    const viewport=sheet.getViewport({scale:1});
    const sx=page.width/viewport.width, sy=page.height/viewport.height;
    if (!Number.isFinite(sx+sy) || Math.abs(sx/sy-1)>0.01) throw Error('Geometry mismatch');
    await Promise.race([sheet.render({canvas:ctx.canvas,viewport,transform:[scale*sx,0,0,scale*sy,-x*scale,-y*scale]}).promise,failure]);
    const text=await Promise.race([sheet.getTextContent(),failure]);
    const runs=[];
    let chars=0;
    for (const run of text.items) {
      if (!('str' in run) || !run.str) continue;
      const [u,v]=viewport.convertToViewportPoint(run.transform[4],run.transform[5]);
      const px=u*sx,py=v*sy;
      const reach=Math.max(run.width,run.height)*Math.max(sx,sy);
      if (px+reach<x || py+reach<y || px-reach>x+w || py-reach>y+h) continue;
      if ((chars+=run.str.length)>64000 || runs.length>=1500)
        return {rotation:viewport.rotation,runs,truncated:true,hasText:true};
      runs.push({x:px,y:py,text:run.str});
    }
    return {rotation:viewport.rotation,runs,truncated:false,hasText:text.items.some(t=>'str' in t && !!t.str)};
  } finally { cancel.abort(); await task.destroy(); }
}

function mathEngine() {
  setMathEngine({
    async render(latex) {
      const el = document.createElement('span');
      katex.render(latex, el, {
        displayMode: true, output: 'html', trust: false, throwOnError: true,
        maxExpand: 200, maxSize: 20, strict: 'error',
      });
      const formula=el.querySelector<HTMLElement>('.katex') ?? el;
      return formula;
    },
    finish() {},
    capture(root,left,top,base) {
      // Only paths generated by pinned KaTeX. Its radical has a very long tail
      // clipped by CSS. Keep the viewport clip when replaying on the canvas.
      const paths=Array.from(root.querySelectorAll('svg'),svg=>{
        const path=svg.querySelector('path:only-child'), matrix=svg.getScreenCTM();
        if(!matrix || !path || !path.hasAttribute('d') || path.hasAttribute('transform'))
          throw Error('Unsupported formula drawing');
        const rect=svg.getBoundingClientRect();
        return {shape:new Path2D(path.getAttribute('d')!),matrix,rect,color:getComputedStyle(svg).color};
      });
      if(!paths.length) return;
      const defaultColor=getComputedStyle(root).color;
      return (ctx,x,y,scale,color)=>{
        for(const {shape,matrix:m,rect,color:fill} of paths) {
          ctx.save();
          ctx.translate(x,y);
          ctx.scale(scale/base,scale/base);
          const clip=new Path2D();
          clip.rect(rect.left-left,rect.top-top,rect.width,rect.height);
          ctx.clip(clip);
          ctx.transform(m.a,m.b,m.c,m.d,m.e-left,m.f-top);
          ctx.fillStyle=fill===defaultColor?color:fill;
          ctx.fill(shape);
          ctx.restore();
        }
      };
    },
  });
}

// Share the exact canvas, font, wrapping and formula logic used for the PNG.
// Bounds describe layout boxes, not an analysis of nontransparent pixels.
export type Measure={item:Item; autoW?:boolean; autoH?:boolean; maxWidth?:number; fitMap?:boolean};
export async function measure(requests:Measure[]) {
  mathEngine();
  const results=[];
  for(const {item,autoW,autoH,maxWidth,fitMap} of requests) {
    const it={...item};
    let visual=itemBounds(it), quality='layout', lines:number|undefined;
    let required:{w:number;h:number}|undefined, overflow=false;
    if(it.type==='text') {
      if(autoW) {
        const natural=layoutText({...it,autoWidth:true});
        it.w=Math.min(maxWidth??480,Math.max(48,Math.ceil(natural.width+1)));
        it.autoWidth=false;
      }
      const l=layoutText(it);
      lines=l.lines.length;
      if(autoH) it.h=Math.ceil(l.height);
      required={w:l.width,h:l.height};
      overflow=l.width>it.w+0.01 || l.height>it.h+0.01;
      const factor=it.align==='center'?0.5:it.align==='right'?1:0;
      visual=rotated(it,it.x+(it.w-l.width)*factor,it.y,l.width,l.height);
    } else if(it.type==='mindmap') {
      let {bounds}=mapLayout(it);
      const width=autoW?(maxWidth??Infinity):it.w;
      const height=autoH?Infinity:it.h;
      if(fitMap) {
        const fit=(b:typeof bounds)=>Math.min(1,width/b.w,height/b.h);
        if(fit(bounds)<1) {
          const layout=it.layout==='balanced'?'right':'balanced';
          const alternative=mapLayout({...it,layout}).bounds;
          if(fit(alternative)>fit(bounds)){it.layout=layout;bounds=alternative;}
        }
        // Keep topic text legible and report the actual footprint if it cannot fit.
        it.scale=Math.max(0.85,fit(bounds));
      }
      required={w:bounds.w*it.scale,h:bounds.h*it.scale};
      overflow=required.w>width+0.01 || required.h>height+0.01;
      visual={x:it.x,y:it.y,...required};
      if(fitMap) Object.assign(it,required);
    } else if(it.type==='formula') {
      const drawing=await renderFormula(it.latex);
      const box=formulaBoxSize(drawing,it.size);
      if(autoW) it.w=box.w;
      // MathJax needs more vertical room than KaTeX for short expressions.
      // Reserve leading on new auto-sized objects only. Width still sets the
      // intended font scale. Use the whole rotated box for collision checks.
      if(autoH) it.h=autoW && drawing.math ? Math.max(2.25*it.size,box.h+FORMULA_PAD*it.size) : box.h;
      required=box;
      visual=itemBounds(it);
      quality=drawing.math?'katex-layout':'source-fallback';
    } else if(it.type==='shape') {
      if(it.label) {
        const {L,inset}=labelLayout(it);
        lines=L.lines.length;
        required={w:L.width/(1-2*inset),h:L.height/(1-2*inset)};
        if(autoH) it.h=Math.max(it.h,Math.ceil(required.h));
        overflow=required.w>it.w+0.01||required.h>it.h+0.01;
        const w=Math.max(it.w,L.width),h=Math.max(it.h,L.height);
        visual=rotated(it,it.x+(it.w-w)/2,it.y+(it.h-h)/2,w,h);
      }
      const pad=it.strokeWidth/2+(isLine(it) && (it.arrowStart || (it.arrowEnd??['arrow','elbow'].includes(it.kind))) ? arrowSize(it.strokeWidth):0);
      visual={x:visual.x-pad,y:visual.y-pad,w:visual.w+2*pad,h:visual.h+2*pad};
      quality='estimated';
    }
    results.push({id:it.id,w:it.w,h:it.h,...(it.type==='mindmap'?{scale:it.scale,mapLayout:it.layout}:{}),visual,quality,required,lines,overflow});
  }
  return results;
}

function rotated(it:Item,x:number,y:number,w:number,h:number) {
  const a=it.rot??0,c=Math.cos(a),s=Math.sin(a);
  const cx=it.x+it.w/2,cy=it.y+it.h/2,dx=x+w/2-cx,dy=y+h/2-cy;
  const width=Math.abs(w*c)+Math.abs(h*s),height=Math.abs(w*s)+Math.abs(h*c);
  return {x:cx+dx*c-dy*s-width/2,y:cy+dx*s+dy*c-height/2,w:width,h:height};
}
