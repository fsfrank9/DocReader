import JSZip from 'jszip';

function esc(value) { return String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

function children(n,name) { return Array.from(n?.children || []).filter(x=>!name || x.localName===name); }

function child(n,name) { return children(n,name)[0]; }

function descendants(n,name) { return Array.from(n?.getElementsByTagName('*') || []).filter(x=>x.localName===name); }

function first(n,name) { return descendants(n,name)[0]; }

function attr(n,name,fallback='') { if (!n) return fallback; return Array.from(n.attributes || []).find(a=>a.localName===name)?.value ?? fallback; }

function num(n,name,fallback=0) { const v=Number(attr(n,name,fallback)); return Number.isFinite(v)?v:fallback; }

function xml(source) { const d=new DOMParser().parseFromString(source,'application/xml'); if(first(d,'parsererror')) throw new Error('文档中的 XML 无法读取'); return d; }

function packagePath(base,target) {
  if (!target || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(target)) return '';
  try {
    const raw=new URL(target,'https://leaf.local/'+base.split('/').map(encodeURIComponent).join('/')).pathname.slice(1);
    try { return decodeURIComponent(raw); } catch { return raw; }
  } catch { return ''; }
}

async function part(zip,path,optional=false) {
  const f=zip.file(path);
  if (!f) { if(optional)return null; throw new Error('文件缺少必要内容：'+path); }
  return xml(await f.async('string'));
}

async function relationships(zip,path) {
  const slash=path.lastIndexOf('/'), relPath=path.slice(0,slash+1)+'_rels/'+path.slice(slash+1)+'.rels';
  const doc=await part(zip,relPath,true);
  return new Map(descendants(doc,'Relationship').map(n=>[attr(n,'Id'),{path:attr(n,'TargetMode')==='External'?'':packagePath(path,attr(n,'Target')),type:attr(n,'Type')}]));
}

function mediaType(path) { return ({png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',gif:'image/gif',webp:'image/webp',svg:'image/svg+xml',bmp:'image/bmp',avif:'image/avif'})[path.split('.').pop().toLowerCase()]||''; }

async function imageUrl(zip,path,urls,cache) {
  const type=mediaType(path);
  if(!type || !zip.file(path))return '';
  if(!cache.has(path)) { const u=URL.createObjectURL(new Blob([await zip.file(path).async('uint8array')],{type})); urls.push(u); cache.set(path,u); }
  return cache.get(path);
}

function richText(n) { return descendants(n,'t').filter(t=>t.parentElement?.localName!=='rPh').map(t=>t.textContent).join(''); }

function hexColor(value) { return /^(?:[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value||'')?'#'+value.slice(-6):''; }

function isNearBlack(hex) { const r=parseInt(hex.slice(1,3),16), g=parseInt(hex.slice(3,5),16), b=parseInt(hex.slice(5,7),16); return r<32&&g<32&&b<32; }

function contrastText(hex) { const r=parseInt(hex.slice(1,3),16), g=parseInt(hex.slice(3,5),16), b=parseInt(hex.slice(5,7),16); return (r*299+g*587+b*114)/1000>140?'#222222':'#f5f5f5'; }

function flagOn(el) { return Boolean(el)&&!['0','false','none'].includes(attr(el,'val').toLowerCase()); }

async function readEpub(zip,urls) {
  const container=await part(zip,'META-INF/container.xml');
  const opf=attr(first(container,'rootfile'),'full-path');
  if(!opf)throw new Error('未找到 EPUB 书籍目录');
  const pkg=await part(zip,opf), metadata=first(pkg,'metadata');
  const title=first(metadata,'title')?.textContent?.trim();
  const manifest=new Map(children(first(pkg,'manifest'),'item').map(n=>[attr(n,'id'),{path:packagePath(opf,attr(n,'href')),type:attr(n,'media-type'),props:attr(n,'properties')}]));
  const spine=children(first(pkg,'spine'),'itemref').filter(n=>attr(n,'linear')!=='no').map(n=>manifest.get(attr(n,'idref'))).filter(n=>n&&n.path&&zip.file(n.path));
  if(!spine.length)throw new Error('EPUB 中没有可阅读的章节（可能是受保护的电子书）');
  const encryption=await part(zip,'META-INF/encryption.xml',true);
  if(encryption) {
    const obfuscation=new Set(['http://www.idpf.org/2008/embedding','http://ns.adobe.com/pdf/enc#RC']);
    const encrypted=new Set(descendants(encryption,'EncryptedData').filter(d=>!obfuscation.has(attr(first(d,'EncryptionMethod'),'Algorithm'))).map(d=>packagePath('',attr(first(d,'CipherReference'),'URI'))).filter(Boolean));
    if(spine.some(item=>encrypted.has(item.path)))throw new Error('此 EPUB 受 DRM 保护，无法直接阅读');
  }
  const ids=new Map(spine.map((n,i)=>[n.path,'epub-chapter-'+(i+1)])), labels=new Map(), cache=new Map(), html=[];
  const nav=[...manifest.values()].find(n=>n.props.split(/\s+/).includes('nav'));
  if(nav&&zip.file(nav.path)) {
    const rawNav=await zip.file(nav.path).async('string');
    const xhtmlNav=new DOMParser().parseFromString(rawNav,'application/xhtml+xml');
    const doc=first(xhtmlNav,'parsererror')||!xhtmlNav.body?new DOMParser().parseFromString(rawNav,'text/html'):xhtmlNav;
    for(const a of doc.querySelectorAll('a[href]')){const path=packagePath(nav.path,a.getAttribute('href').split('#')[0]||nav.path), text=a.textContent.trim();if(text&&!labels.has(path))labels.set(path,text);}
  }
  const ncx=[...manifest.values()].find(n=>n.type==='application/x-dtbncx+xml');
  if(ncx && zip.file(ncx.path)) {
    const doc=await part(zip,ncx.path);
    for(const p of descendants(doc,'navPoint')) {
      const src=attr(child(p,'content'),'src').split('#')[0], path=packagePath(ncx.path,src), text=first(child(p,'navLabel'),'text')?.textContent?.trim();
      if(text&&!labels.has(path))labels.set(path,text);
    }
  }
  for(const [i,item] of spine.entries()) {
    const raw=await zip.file(item.path).async('string');
    const xhtml=new DOMParser().parseFromString(raw,'application/xhtml+xml');
    const doc=first(xhtml,'parsererror')||!xhtml.body?new DOMParser().parseFromString(raw,'text/html'):xhtml;
    const body=document.createElement('div');
    const root=doc.body||doc.documentElement;
    if(root)for(const node of Array.from(root.childNodes))body.append(document.importNode(node,true));
    const docTitle=(doc.querySelector('title')||first(doc,'title'))?.textContent?.trim();
    const label=labels.get(item.path)||body.querySelector('h1,h2,h3')?.textContent?.trim()||docTitle||'第 '+(i+1)+' 章';
    // Use the reader's typography; do not import book-level styles or scripts.
    body.querySelectorAll('script,style,link,iframe,object,embed,form,base,meta,title,audio,video,source,track,svg use').forEach(n=>n.remove());
    const keepStyle=['font-weight','font-style','text-decoration','text-align','vertical-align','white-space','font-variant','direction'];
    body.querySelectorAll('[style],[srcset]').forEach(n=>{const css=keepStyle.map(k=>[k,n.style?.getPropertyValue(k)]).filter(([,v])=>v&&/^[a-z0-9\s-]+$/i.test(v)).map(([k,v])=>k+':'+v).join(';');n.removeAttribute('style');if(css)n.setAttribute('style',css);n.removeAttribute('srcset');});
    const id=ids.get(item.path);
    body.querySelectorAll('[id],a[name]').forEach(n=>{const old=n.id||n.getAttribute('name'); n.id=id+'--'+old;n.removeAttribute('name');});
    for(const a of body.querySelectorAll('a[href]')) {
      const href=a.getAttribute('href'), hash=href.indexOf('#'), path=hash<0?href:href.slice(0,hash);
      if(/^(https?:|mailto:|tel:)/i.test(href))continue;
      const target=path?packagePath(item.path,path):item.path, chapter=ids.get(target);
      let fragment=hash>=0?href.slice(hash+1):'';
      try{fragment=decodeURIComponent(fragment);}catch{}
      if(chapter) a.setAttribute('href','#'+encodeURIComponent(chapter+(fragment?'--'+fragment:'')));
      else a.removeAttribute('href');
    }
    for(const img of body.querySelectorAll('img,svg image')) {
      const src=img.getAttribute('src')||attr(img,'href'), path=packagePath(item.path,src);
      const u=await imageUrl(zip,path,urls,cache);
      if(u) {
        if(img.localName==='image') { const repl=document.createElement('img');repl.src=u;repl.alt='';(img.closest('svg')||img).replaceWith(repl); }
        else img.setAttribute('src',u);
      } else if(!/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(src||'')) { const alt=img.getAttribute('alt');img.replaceWith(document.createTextNode(alt||'')); }
    }
    const head=body.querySelector('h1,h2');
    if(head && head.textContent.trim()===label) {
      if(head.id) { const anchor=document.createElement('span');anchor.id=head.id;head.replaceWith(anchor); }
      else head.remove();
    }
    html.push('<section class="epub-chapter"><h2 id="'+esc(id)+'">'+esc(label)+'</h2>'+body.innerHTML+'</section>');
  }
  return {title,html:html.join('')};
}

function columnNumber(ref) { let n=0;for(const c of (String(ref).match(/^[A-Z]+/i)?.[0]||'').toUpperCase()) n=n*26+c.charCodeAt(0)-64;return n; }

function columnLabel(n) { let s='';while(n){n--;s=String.fromCharCode(65+n%26)+s;n=Math.floor(n/26);}return s; }

function cellRef(ref) { return [columnNumber(ref),Number(String(ref).match(/\d+$/)?.[0])||0]; }

const builtinNumberFormats={1:'0',2:'0.00',3:'#,##0',4:'#,##0.00',5:'$#,##0',6:'$#,##0',7:'$#,##0.00',8:'$#,##0.00',9:'0%',10:'0.00%',11:'0.00E+00',14:'m/d/yy',15:'d-mmm-yy',16:'d-mmm',17:'mmm-yy',18:'h:mm AM/PM',19:'h:mm:ss AM/PM',20:'h:mm',21:'h:mm:ss',22:'m/d/yy h:mm',27:'yyyy/m/d',28:'m/d',29:'m/d',30:'m/d/yy',31:'yyyy/m/d',32:'h:mm',33:'h:mm:ss',34:'h:mm',35:'h:mm:ss',36:'yyyy/m/d',37:'#,##0 ;(#,##0)',38:'#,##0 ;[Red](#,##0)',39:'#,##0.00;(#,##0.00)',40:'#,##0.00;[Red](#,##0.00)',41:'#,##0',42:'$#,##0',43:'#,##0.00',44:'$#,##0.00',45:'mm:ss',46:'[h]:mm:ss',47:'mm:ss.0',49:'@',50:'yyyy/m/d',51:'m/d',52:'yyyy/m',53:'m/d',54:'m/d',55:'h:mm',56:'h:mm:ss',57:'yyyy/m/d',58:'m/d'};

function excelExponent(text,digits=2) { return text.replace(/e([+-])(\d+)$/i,(_,sign,exp)=>'E'+sign+exp.padStart(digits,'0')); }

// Excel's General format shows about ten significant digits and switches to scientific notation for extreme values.
function generalNumber(n) {
  const abs=Math.abs(n);
  if(abs!==0&&(abs>=1e11||abs<1e-9))return excelExponent(n.toExponential(5).replace(/\.?0+e/,'e'));
  return excelExponent(String(Number(n.toPrecision(10))));
}

function formatLiteral(tokens) { return tokens.map(t=>t[0]==='"'?t.slice(1,-1):t[0]==='\\'?t[1]:t[0]==='_'?' ':t[0]==='*'?'':t).join(''); }

function spreadsheetNumber(value,format,id,date1904) {
  if(value==='' || !Number.isFinite(Number(value)))return value;
  const n=Number(value);
  const pattern=format||builtinNumberFormats[id]||'General';
  if(pattern==='@')return value;
  if(/^general$/i.test(pattern))return generalNumber(n);
  // Sections are positive;negative;zero;text. A dedicated negative section shows the absolute value with its own signs.
  const sections=pattern.split(';');
  const negativeSection=n<0&&sections.length>1, zeroSection=n===0&&sections.length>2;
  const section=negativeSection?sections[1]:zeroSection?sections[2]:sections[0];
  const f=section.replace(/"[^"]*"|\\.|_\S|\*\S|\[(?!h+\]|m+\]|s+\])[^\]]*\]/gi,'');
  const core=f.replace(/AM\/PM|A\/P/gi,'');
  if(/[ymdhs]/i.test(core)&&!/[eE][+-]/.test(core)) {
    if(/\[h+\]/i.test(f)) {
      const sign=n<0?'-':'', totalSec=Math.round(Math.abs(n)*86400);
      const hh=Math.floor(totalSec/3600), mm=Math.floor((totalSec%3600)/60), ss=totalSec%60;
      return sign+hh+':'+String(mm).padStart(2,'0')+(/s/i.test(f)?':'+String(ss).padStart(2,'0'):'');
    }
    if(!date1904 && Math.floor(n)===60 && /[yd]/i.test(core))return '1900-02-29'+(/[hs]/i.test(core)?' '+new Date(Math.round((n%1)*86400000)).toISOString().slice(11,19):'');
    const day=Math.floor(n), base=Date.UTC(date1904?1904:1899,date1904?0:11,date1904?1:31);
    const d=new Date(base+Math.round((n-(!date1904&&day>=60?1:0))*86400000));
    if(!Number.isFinite(d.getTime()))return value;
    const hasDate=/[yd]/i.test(core)||(/m/i.test(core)&&!/[hs]/i.test(core));
    let time='';
    if(/[hs]/i.test(core)) {
      const pad=v=>String(v).padStart(2,'0'), hours=d.getUTCHours(), marker=f.match(/AM\/PM|A\/P/i)?.[0];
      const seconds=/s/i.test(core)?':'+pad(d.getUTCSeconds()):'';
      const suffix=marker?' '+(marker.length>3?(hours<12?'AM':'PM'):(hours<12?'A':'P')):'';
      time=/h/i.test(core)?(marker?String(hours%12||12):pad(hours))+':'+pad(d.getUTCMinutes())+seconds+suffix:pad(d.getUTCMinutes())+seconds;
    }
    return [hasDate?d.toISOString().slice(0,10):'',time].filter(Boolean).join(' ')||value;
  }
  let abs=Math.abs(n);
  const sign=n<0&&!negativeSection?'-':'';
  // Currency tags such as [$¥-804] become literal text; other bracketed codes ([Red], [>=100]) are dropped.
  const body=section.replace(/\[\$([^\]-]*)(?:-[^\]]*)?\]/g,(_,symbol)=>symbol?'"'+symbol.replace(/"/g,'')+'"':'').replace(/\[[^\]]*\]/g,'');
  const tokens=body.match(/"[^"]*"|\\.|_.|\*.|[\s\S]/g)||[];
  if(/general/i.test(body)) {
    const [before,after='']=body.split(/general/i);
    return sign+formatLiteral(before.match(/"[^"]*"|\\.|_.|\*.|[\s\S]/g)||[])+generalNumber(abs)+formatLiteral(after.match(/"[^"]*"|\\.|_.|\*.|[\s\S]/g)||[]);
  }
  const placeholder=t=>t==='0'||t==='#'||t==='?';
  const first=tokens.findIndex(placeholder), last=tokens.findLastIndex(placeholder);
  if(first<0)return formatLiteral(tokens);
  let after=last+1;
  while(tokens[after]===',') { abs/=1000; after++; }
  abs*=100**tokens.filter(t=>t==='%').length;
  const span=tokens.slice(first,last+1).join(''), prefix=formatLiteral(tokens.slice(0,first)), suffix=formatLiteral(tokens.slice(after));
  const exponent=span.match(/^(.*?)E[+-](.*)$/i);
  if(exponent) {
    const places=(exponent[1].split('.')[1]||'').replace(/[^0#?]/g,'').length;
    return sign+prefix+excelExponent(abs.toExponential(Math.min(20,places)),Math.max(1,exponent[2].replace(/[^0#?]/g,'').length))+suffix;
  }
  const [whole,fraction='']=span.split('.');
  const decimals=fraction.replace(/[^0#?]/g,'');
  const out=new Intl.NumberFormat('en-US',{
    useGrouping:whole.includes(','),
    minimumIntegerDigits:Math.min(21,Math.max(1,(whole.match(/0/g)||[]).length)),
    minimumFractionDigits:Math.min(20,(decimals.match(/0/g)||[]).length),
    maximumFractionDigits:Math.min(20,decimals.length),
  }).format(abs);
  return sign+prefix+out+suffix;
}

function worksheetStyles(doc) {
  const root=doc?.documentElement;
  const formats=new Map(children(child(root,'numFmts'),'numFmt').map(n=>[num(n,'numFmtId'),attr(n,'formatCode')]));
  const fonts=children(child(root,'fonts'),'font'), fills=children(child(root,'fills'),'fill');
  return children(child(root,'cellXfs'),'xf').map(x=>{
    const font=fonts[num(x,'fontId')], fill=child(fills[num(x,'fillId')],'patternFill'), alignment=child(x,'alignment');
    const css=[], color=hexColor(attr(child(font,'color'),'rgb')), bg=attr(fill,'patternType')==='solid'?hexColor(attr(child(fill,'fgColor'),'rgb')):'';
    if(flagOn(child(font,'b')))css.push('font-weight:700');
    if(flagOn(child(font,'i')))css.push('font-style:italic');
    if(flagOn(child(font,'u')))css.push('text-decoration:underline');
    if(color&&(bg||!isNearBlack(color)))css.push('color:'+color);
    if(bg){css.push('background-color:'+bg);if(!color)css.push('color:'+contrastText(bg));}
    const align=attr(alignment,'horizontal');if(['left','center','right','justify'].includes(align))css.push('text-align:'+align);
    if(['1','true'].includes(attr(alignment,'wrapText').toLowerCase()))css.push('white-space:pre-wrap');
    return {id:num(x,'numFmtId'),pattern:formats.get(num(x,'numFmtId')),css:css.join(';')};
  });
}

async function readXlsx(zip) {
  const path='xl/workbook.xml', book=await part(zip,path), rels=await relationships(zip,path);
  const stringsPath=[...rels.values()].find(r=>r.type.endsWith('/sharedStrings'))?.path||'xl/sharedStrings.xml';
  const stylePath=[...rels.values()].find(r=>r.type.endsWith('/styles'))?.path||'xl/styles.xml';
  const strings=descendants(await part(zip,stringsPath,true),'si').map(richText);
  const styles=worksheetStyles(await part(zip,stylePath,true));
  const date1904=['1','true'].includes(attr(first(book,'workbookPr'),'date1904'));
  const html=[];
  for(const sheet of children(first(book,'sheets'),'sheet')) {
    const file=rels.get(attr(sheet,'id'))?.path;
    if(!file)continue;
    const doc=await part(zip,file,true);
    if(!doc)continue;
    const rows=new Map(), cols=new Set(), merges=[];
    let prevRow=0;
    for(const row of children(first(doc,'sheetData'),'row')) {
      const r=num(row,'r',prevRow+1);prevRow=r;const cells=new Map();let prevCol=0;
      for(const c of children(row,'c')) {
        const col=columnNumber(attr(c,'r'))||prevCol+1;prevCol=col;
        const type=attr(c,'t'), raw=child(c,'v')?.textContent??'', formula=child(c,'f')?.textContent?.trim()||null, style=styles[num(c,'s')]||{};
        let value=raw;
        if(type==='s')value=strings[Number(raw)]??raw;
        else if(type==='inlineStr')value=richText(child(c,'is'));
        else if(type==='b')value=raw==='1'?'TRUE':'FALSE';
        else if(!type||type==='n')value=spreadsheetNumber(raw,style.pattern,style.id,date1904);
        if(formula&&raw==='')value='='+formula;
        if(value!==''||formula){cols.add(col);cells.set(col,{value,formula,css:style.css||'',numeric:(!type||type==='n')&&raw!==''});}
      }
      if(cells.size)rows.set(r,cells);
    }
    for(const m of descendants(doc,'mergeCell')) {
      const [a,b]=attr(m,'ref').split(':'),[c1,r1]=cellRef(a),[c2,r2]=cellRef(b||a);
      if(!c1||!r1||c2<c1||r2<r1)continue;
      cols.add(c1);cols.add(c2);if(!rows.has(r1))rows.set(r1,new Map());if(!rows.has(r2))rows.set(r2,new Map());merges.push({c1,c2,r1,r2});
    }
    const name=attr(sheet,'name','工作表')+(attr(sheet,'state')&&attr(sheet,'state')!=='visible'?'（隐藏）':'');
    if(!rows.size){html.push('<section class="xlsx-sheet"><h2>'+esc(name)+'</h2><p>空白工作表</p></section>');continue;}
    const rs=[...rows.keys()].sort((a,b)=>a-b), used=[...cols].sort((a,b)=>a-b);
    const width=used.at(-1)-used[0]+1;
    const cs=width<=256?Array.from({length:width},(_,i)=>used[0]+i):used;
    const start=new Map(), end=new Map(), active=new Set();
    for(const m of merges){if(!start.has(m.r1))start.set(m.r1,[]);start.get(m.r1).push(m);if(!end.has(m.r2))end.set(m.r2,[]);end.get(m.r2).push(m);}
    const table=['<table class="xlsx-grid"><thead><tr><th class="sheet-index">#</th>',...cs.map(c=>'<th>'+columnLabel(c)+'</th>'),'</tr></thead><tbody>'];
    for(const r of rs) {
      for(const m of start.get(r)||[])active.add(m);
      const cells=rows.get(r), row=['<tr><th class="sheet-index">'+r+'</th>'];let blank=0;
      const flush=()=>{if(blank){row.push('<td colspan="'+blank+'"></td>');blank=0;}};
      for(let i=0;i<cs.length;i++) {
        const c=cs[i], merge=[...active].find(m=>c>=m.c1&&c<=m.c2);
        if(merge&&(r!==merge.r1||c!==merge.c1)){flush();continue;}
        const cell=cells.get(c);
        if(!cell&&!merge){blank++;continue;}
        flush();
        const span=merge?' colspan="'+cs.filter(k=>k>=merge.c1&&k<=merge.c2).length+'" rowspan="'+rs.filter(k=>k>=merge.r1&&k<=merge.r2).length+'"':'';
        const css=cell?.css||'', numeric=cell?.numeric?' class="sheet-number"':'', formula=cell?.formula?' title="'+esc('='+cell.formula)+'"':'';
        row.push('<td'+span+numeric+formula+(css?' style="'+esc(css)+'"':'')+'>'+esc(cell?.value||'').replace(/\r\n?|\n/g,'<br>')+'</td>');
      }
      flush();table.push(row.join('')+'</tr>');
      for(const m of end.get(r)||[])active.delete(m);
    }
    table.push('</tbody></table>');
    html.push('<section class="xlsx-sheet"><h2>'+esc(name)+'</h2><p class="rich-caption">'+rs.length+' 行 · '+cs.length+' 列'+(width>256?'（仅列出有内容或合并边界的列）':'')+' · 行号对应原工作表</p>'+table.join('')+'</section>');
  }
  if(!html.length)throw new Error('未找到可阅读的 Excel 工作表');
  return {html:html.join('')};
}

function pptColor(node,theme) {
  if(!node)return '';
  const c=child(node,'srgbClr')||child(node,'schemeClr')||child(node,'sysClr')||child(node,'prstClr');
  if(!c)return '';
  const value=attr(c,'val');
  if(c.localName==='schemeClr')return theme[value]||theme[({tx1:'dk1',tx2:'dk2',bg1:'lt1',bg2:'lt2'})[value]]||'';
  if(c.localName==='sysClr')return hexColor(attr(c,'lastClr'));
  if(c.localName==='prstClr')return ({black:'#000000',white:'#ffffff',red:'#ff0000',blue:'#0000ff',green:'#008000',gray:'#808080',yellow:'#ffff00'})[value]||'';
  return hexColor(value);
}

function themeColors(doc) { const map={dk1:'#000000',lt1:'#ffffff',dk2:'#44546a',lt2:'#eeeeee',accent1:'#4472c4',accent2:'#ed7d31',accent3:'#a5a5a5',accent4:'#ffc000',accent5:'#5b9bd5',accent6:'#70ad47'};for(const el of children(first(doc,'clrScheme'))) { const c=pptColor(el,map);if(c)map[el.localName]=c; }return map; }

function pptPlaceholder(shape) { const p=first(shape,'ph');return p?{idx:attr(p,'idx',''),type:attr(p,'type','body')}:null; }

function pptShapes(doc) { return children(first(doc,'spTree')).filter(n=>['sp','pic','graphicFrame','grpSp','cxnSp'].includes(n.localName)); }

function findPlaceholder(doc,ph) { if(!ph)return null;const list=pptShapes(doc).filter(n=>pptPlaceholder(n));return (ph.idx!==''?list.find(n=>pptPlaceholder(n).idx===ph.idx):null)||list.find(n=>pptPlaceholder(n).type===ph.type); }

function pptTransform(shape) { return child(child(shape,'spPr'),'xfrm')||child(child(shape,'grpSpPr'),'xfrm')||child(shape,'xfrm'); }

function pptBox(xfrm) {
  const off=child(xfrm,'off'), ext=child(xfrm,'ext');
  return off&&ext?{x:num(off,'x'),y:num(off,'y'),w:num(ext,'cx'),h:num(ext,'cy'),rot:num(xfrm,'rot')/60000}:null;
}

const symbolBullets={'§':'▪','Ø':'➢','ü':'✓','q':'❑','v':'❖','n':'■','l':'●','·':'•'};

function autoNumber(type,n) {
  const roman=v=>[[1000,'m'],[900,'cm'],[500,'d'],[400,'cd'],[100,'c'],[90,'xc'],[50,'l'],[40,'xl'],[10,'x'],[9,'ix'],[5,'v'],[4,'iv'],[1,'i']].reduce((s,[k,r])=>{while(v>=k){s+=r;v-=k;}return s;},'');
  const alpha=v=>{let s='';while(v>0){v--;s=String.fromCharCode(97+v%26)+s;v=Math.floor(v/26);}return s;};
  let label=/^alpha/.test(type)?alpha(n):/^roman/.test(type)?roman(n):String(n);
  if(/Uc/.test(type))label=label.toUpperCase();
  return /ParenBoth$/.test(type)?'('+label+')':/ParenR$/.test(type)?label+')':/Period$/.test(type)?label+'.':label;
}

// Paragraph properties are inherited: slide paragraph, shape list style, layout and master placeholders, then the master's text styles.
function pptText(body,layoutBody,masterBody,ph,theme,slideWidth,textStyle) {
  if(!body)return '';
  const out=[], counters=[];
  const lvlStyle=(holder,lvl)=>child(child(holder,'lstStyle'),'lvl'+(lvl+1)+'pPr');
  const cqw=v=>v/slideWidth*100+'cqw';
  for(const p of children(body,'p')) {
    const pp=child(p,'pPr'), lvl=Math.min(8,num(pp,'lvl'));
    const chain=[pp,lvlStyle(body,lvl),lvlStyle(layoutBody,lvl),lvlStyle(masterBody,lvl),child(textStyle,'lvl'+(lvl+1)+'pPr')].filter(Boolean);
    const value=(nodes,name,fallback)=>{const n=nodes.find(n=>attr(n,name)!=='');return n?attr(n,name):fallback;};
    const defs=chain.map(n=>child(n,'defRPr')).filter(Boolean);
    const defFill=defs.map(n=>child(n,'solidFill')).find(Boolean);
    const isTitle=['title','ctrTitle'].includes(ph?.type), size=Number(value(defs,'sz',isTitle?3200:1800))/100;
    const align=value(chain,'algn','l'), pCss=['text-align:'+({ctr:'center',r:'right',just:'justify',l:'left'}[align]||'left'),'font-size:'+cqw(size*12700)];
    const margin=Number(value(chain,'marL',0))||0, indent=Number(value(chain,'indent',0))||0;
    if(margin)pCss.push('padding-left:'+cqw(margin));
    if(indent)pCss.push('text-indent:'+cqw(indent));
    const runs=children(p).map(r=>{
      if(r.localName==='br')return '<br>';
      if(!['r','fld'].includes(r.localName))return '';
      const t=child(r,'t')?.textContent??'', rp=child(r,'rPr'), css=[];
      const color=pptColor(child(rp,'solidFill'),theme)||pptColor(defFill,theme);if(color)css.push('color:'+color);
      const flag=name=>attr(rp,name,value(defs,name,''));
      if(flag('b')==='1')css.push('font-weight:700');
      if(flag('i')==='1')css.push('font-style:italic');
      if(flag('u')&&flag('u')!=='none')css.push('text-decoration:underline');
      const sz=num(rp,'sz');if(sz)css.push('font-size:'+cqw(sz/100*12700));
      return '<span'+(css.length?' style="'+css.join(';')+'"':'')+'>'+esc(t)+'</span>';
    }).join('');
    // The nearest level that says anything about bullets decides; empty paragraphs never show one.
    const bullets=chain.find(n=>child(n,'buNone')||child(n,'buChar')||child(n,'buAutoNum')||child(n,'buBlip'));
    let prefix='';
    counters.length=lvl+1;
    if(runs.replace(/<[^>]+>/g,'').trim()&&bullets&&!child(bullets,'buNone')) {
      const char=child(bullets,'buChar'), number=child(bullets,'buAutoNum');
      if(number) {
        counters[lvl]=(counters[lvl]??num(number,'startAt',1)-1)+1;
        prefix=autoNumber(attr(number,'type','arabicPeriod'),counters[lvl]);
      } else {
        const font=attr(child(chain.find(n=>child(n,'buFont'))||null,'buFont'),'typeface');
        const raw=attr(char,'char','•');
        prefix=/wingdings|symbol/i.test(font)?symbolBullets[raw]||'•':raw;
      }
      prefix='<span class="pptx-bullet"'+(indent<0?' style="min-width:'+cqw(-indent)+'"':'')+'>'+esc(prefix)+'</span>';
    } else counters[lvl]=undefined;
    out.push('<p style="'+pCss.join(';')+'">'+prefix+(runs||'&nbsp;')+'</p>');
  }
  return out.join('');
}


async function pptShape(shape,ctx,transform) {
  const {zip,rels,urls,cache,theme,W,H,layout,master}=ctx;
  const ph=pptPlaceholder(shape), lp=findPlaceholder(layout,ph), mp=findPlaceholder(master,ph);
  const xfrm=pptTransform(shape)||pptTransform(lp)||pptTransform(mp);
  let box=pptBox(xfrm)||pptBox(pptTransform(lp))||pptBox(pptTransform(mp));
  if(!box) { if(!first(shape,'t'))return '';box={x:W*.05,y:H*.1,w:W*.9,h:H*.8,rot:0}; }
  const {x,y,sx,sy}=transform;
  const X=x+box.x*sx,Y=y+box.y*sy,BW=box.w*sx,BH=box.h*sy;
  if(shape.localName==='grpSp') {
    const off=child(xfrm,'chOff'), ext=child(xfrm,'chExt'), nx=BW/Math.max(1,num(ext,'cx',box.w)), ny=BH/Math.max(1,num(ext,'cy',box.h));
    const trans={x:X-num(off,'x')*nx,y:Y-num(off,'y')*ny,sx:nx,sy:ny};
    return (await Promise.all(children(shape).filter(n=>['sp','pic','graphicFrame','grpSp','cxnSp'].includes(n.localName)).map(n=>pptShape(n,ctx,trans)))).join('');
  }
  const props=child(shape,'spPr'), fill=pptColor(child(props,'solidFill'),theme), line=child(props,'ln'), stroke=pptColor(child(line,'solidFill'),theme);
  const css=['left:'+(X/W*100)+'%','top:'+(Y/H*100)+'%','width:'+(BW/W*100)+'%','height:'+(BH/H*100)+'%'];
  if(box.rot)css.push('transform:rotate('+box.rot+'deg)');
  if(fill)css.push('background-color:'+fill);
  if(stroke && shape.localName!=='cxnSp')css.push('border:'+Math.max(.08,num(line,'w',12700)/W*100)+'cqw solid '+stroke);
  const geom=attr(child(props,'prstGeom'),'prst');if(geom==='ellipse')css.push('border-radius:50%');if(geom==='roundRect')css.push('border-radius:8%');
  let content='';
  if(shape.localName==='pic') {
    const blip=first(shape,'blip'), src=rels.get(attr(blip,'embed'))?.path||'';
    const u=await imageUrl(zip,src,urls,cache);
    const label=attr(first(shape,'cNvPr'),'descr')||attr(first(shape,'cNvPr'),'name','图片');
    content=u?'<img src="'+esc(u)+'" alt="'+esc(label)+'">':'<span class="pptx-unavailable">图片无法预览</span>';
  } else if(shape.localName==='graphicFrame') {
    const table=first(shape,'tbl');
    if(table)content='<table class="pptx-table">'+children(table,'tr').map(tr=>'<tr>'+children(tr,'tc').filter(tc=>!['1','true'].includes(attr(tc,'hMerge').toLowerCase())&&!['1','true'].includes(attr(tc,'vMerge').toLowerCase())).map(tc=>'<td'+(num(tc,'gridSpan',1)>1?' colspan="'+num(tc,'gridSpan')+'"':'')+(num(tc,'rowSpan',1)>1?' rowspan="'+num(tc,'rowSpan')+'"':'')+'>'+pptText(child(tc,'txBody'),null,null,null,theme,W)+'</td>').join('')+'</tr>').join('')+'</table>';
    else {
      const chart=first(shape,'chart'), chartPath=rels.get(attr(chart,'id'))?.path, c=chartPath?await part(zip,chartPath,true):null;
      const series=descendants(c,'ser');
      if(series.length)content='<div class="pptx-chart-text">'+series.map(s=>{const title=first(child(s,'tx'),'v')?.textContent||'数据系列';const cats=descendants(child(s,'cat'),'v').map(n=>n.textContent), values=descendants(child(s,'val'),'v').map(n=>n.textContent);return '<p><b>'+esc(title)+'</b></p><p>'+values.map((v,i)=>esc(cats[i]||String(i+1))+': '+esc(v)).join(' · ')+'</p>';}).join('')+'</div>';
      else content='<span class="pptx-unavailable">此图形对象暂不支持预览</span>';
    }
  } else {
    const body=child(shape,'txBody'), bodies=[body,child(lp,'txBody'),child(mp,'txBody')].map(b=>child(b,'bodyPr')).filter(Boolean);
    const inheritedAttr=(name)=>{const n=bodies.find(n=>attr(n,name)!=='');return n?attr(n,name):'';};
    const anchor=inheritedAttr('anchor');if(anchor==='ctr')css.push('justify-content:center');if(anchor==='b')css.push('justify-content:flex-end');
    if(body){const margins=['tIns','rIns','bIns','lIns'].map((k,i)=>Math.max(0,Number(inheritedAttr(k)||(i%2?91440:45720)))/W*100+'cqw');css.push('padding:'+margins.join(' '));}
    const styles=first(master,'txStyles'), type=ph?.type;
    const textStyle=child(styles,!ph?'otherStyle':['title','ctrTitle'].includes(type)?'titleStyle':['body','obj','subTitle'].includes(type)?'bodyStyle':'otherStyle');
    content=pptText(body,child(lp,'txBody'),child(mp,'txBody'),ph,theme,W,textStyle);
    if(shape.localName==='cxnSp'&&!fill){
      const vertical=BH>BW;
      css.push((vertical?'border-left:':'border-top:')+Math.max(.08,num(line,'w',12700)/W*100)+'cqw solid '+(stroke||'#777777'),vertical?'min-width:1px':'min-height:1px');
    }
  }
  return '<div class="pptx-shape" style="'+css.join(';')+'">'+content+'</div>';
}

async function readPptx(zip,urls) {
  const path='ppt/presentation.xml', pres=await part(zip,path), rels=await relationships(zip,path), size=first(pres,'sldSz');
  const W=num(size,'cx',12192000)||12192000,H=num(size,'cy',6858000)||6858000, cache=new Map(), html=[];
  for(const [i,item] of children(first(pres,'sldIdLst'),'sldId').entries()) {
    // sldId has a numeric id and a relationship id; choose the namespaced relationship.
    const rid=Array.from(item.attributes).find(a=>a.localName==='id'&&a.namespaceURI)?.value;
    const slidePath=rels.get(rid)?.path;if(!slidePath)continue;
    const slide=await part(zip,slidePath), sr=await relationships(zip,slidePath);
    const layoutPath=[...sr.values()].find(r=>r.type.endsWith('/slideLayout'))?.path;
    const layout=layoutPath?await part(zip,layoutPath,true):null, lr=layoutPath?await relationships(zip,layoutPath):new Map();
    const masterPath=[...lr.values()].find(r=>r.type.endsWith('/slideMaster'))?.path;
    const master=masterPath?await part(zip,masterPath,true):null, mr=masterPath?await relationships(zip,masterPath):new Map();
    const themePath=[...mr.values()].find(r=>r.type.endsWith('/theme'))?.path;
    const theme=themeColors(themePath?await part(zip,themePath,true):null);
    const bg=(d)=>pptColor(child(first(d,'bgPr'),'solidFill'),theme);
    const background=bg(slide)||bg(layout)||bg(master)||theme.lt1||'#ffffff';
    const shapes=pptShapes(slide), titleShape=shapes.find(s=>['title','ctrTitle'].includes(pptPlaceholder(s)?.type));
    const title=titleShape?richText(titleShape).trim(): '';
    const context={zip,rels:sr,urls,cache,theme,W,H,layout,master};
    const content=(await Promise.all(shapes.map(s=>pptShape(s,context,{x:0,y:0,sx:1,sy:1})))).join('');
    html.push('<section class="pptx-slide"><h2>第 '+(i+1)+' 页'+(title?' · '+esc(title):'')+'</h2><div class="pptx-canvas" style="aspect-ratio:'+W+' / '+H+';background-color:'+background+';color:'+(theme.dk1||'#000000')+'">'+content+'</div></section>');
  }
  if(!html.length)throw new Error('未找到可阅读的幻灯片');
  return {html:html.join('')};
}

function rtfCodePage(n) { return ({65001:'utf-8',936:'gbk',950:'big5',932:'shift_jis',949:'euc-kr',874:'windows-874',1250:'windows-1250',1251:'windows-1251',1252:'windows-1252',1253:'windows-1253',1254:'windows-1254',1255:'windows-1255',1256:'windows-1256',1257:'windows-1257',1258:'windows-1258',10000:'macintosh',437:'ibm437',850:'ibm850'})[n]||'windows-1252'; }

function rtfByteString(bytes) { let str='';for(let i=0;i<bytes.length;i+=16384)str+=String.fromCharCode(...bytes.subarray(i,i+16384));return str; }

function rtfGroup(source,word) {
  const match=source.match(new RegExp('\\{\\s*\\\\'+word+'(?![a-z])','i'));
  if(!match)return '';
  const start=match.index;
  let depth=0;
  for(let i=start;i<source.length;i++){
    if(source[i]==='\\'){if(/[{}\\]/.test(source[i+1]||''))i++;continue;}
    if(source[i]==='{')depth++;if(source[i]==='}'&&--depth===0)return source.slice(start,i+1);
  }
  return '';
}

async function readRtf(blob,urls) {
  const source=rtfByteString(new Uint8Array(await blob.arrayBuffer()));
  if(!/^\s*\{\\rtf\d/i.test(source))throw new Error('文件不是有效的 RTF 文档');
  const fonts=new Map(), colorTable=rtfGroup(source,'colortbl').split(';').map(s=>{
    const rgb=['red','green','blue'].map(k=>s.match(new RegExp('\\\\'+k+'(\\d+)'))?.[1]);
    return rgb.every(v=>v!=null)?'#'+rgb.map(v=>Math.min(255,Number(v)).toString(16).padStart(2,'0')).join(''):'';
  });
  const charsets={0:1252,2:'symbol',77:10000,128:932,129:949,134:936,136:950,161:1253,162:1254,163:1258,177:1255,178:1256,186:1257,204:1251,222:874,238:1250,255:437};
  const fonttbl=rtfGroup(source,'fonttbl');
  if(fonttbl){
    let flat='', depth=0, skipDepth=0;
    for(let i=0;i<fonttbl.length;i++){
      const c=fonttbl[i];
      if(c==='\\'&&/[{}\\]/.test(fonttbl[i+1]||'')){if(!skipDepth)flat+=c+fonttbl[i+1];i++;continue;}
      if(c==='{'){depth++;if(!skipDepth&&fonttbl[i+1]==='\\'&&fonttbl[i+2]==='*')skipDepth=depth;else if(!skipDepth)flat+=c;continue;}
      if(c==='}'){if(skipDepth===depth){skipDepth=0;depth--;continue;}depth--;if(!skipDepth)flat+=c;continue;}
      if(!skipDepth)flat+=c;
    }
    for(const m of flat.matchAll(/\\f(\d+)([^;{}]*);/g)){
      const charset=m[2].match(/\\fcharset(\d+)/)?.[1], cp=m[2].match(/\\cpg(\d+)/)?.[1];
      const resolved=cp?Number(cp):charset!=null?charsets[charset]:undefined;
      if(resolved)fonts.set(Number(m[1]),resolved);
    }
  }
  const initial=Number(source.match(/\\ansicpg(\d+)/)?.[1]||1252);
  const defaults={skip:false,uc:1,cp:initial,font:null,b:false,i:false,u:false,strike:false,vertical:'',size:0,fg:0,bg:0,align:'left',level:9,picture:null};
  let state={...defaults},stack=[],fallback=0,bytes=[],runs=[],blocks=[],cells=[],cellParagraphs=[],table=[],inTable=false,paraProps=null,decoderCache=new Map(),footnotes=[],outer=null;
  const skipWords=new Set(['fonttbl','colortbl','stylesheet','info','generator','filetbl','listtable','listoverridetable','revtbl','rsidtbl','xmlnstbl','datastore','themedata','colorschememapping','header','headerl','headerr','headerf','footer','footerl','footerr','footerf','annotation','object','objdata','fldinst','nonshppict','shp','shpinst']);
  function write(s) {
    if(!s||state.skip||state.picture)return;
    paraProps={align:state.align,level:state.level};
    const style=[];
    if(state.b)style.push('font-weight:700');if(state.i)style.push('font-style:italic');
    if(state.u||state.strike)style.push('text-decoration:'+([state.u?'underline':'',state.strike?'line-through':''].filter(Boolean).join(' ')));
    if(state.size)style.push('font-size:'+Math.max(.5,Math.min(4,state.size/24))+'em');
    const fg=colorTable[state.fg], bg=colorTable[state.bg];
    if(fg&&(bg||!isNearBlack(fg)))style.push('color:'+fg);
    if(bg){style.push('background-color:'+bg);if(!fg)style.push('color:'+contrastText(bg));}
    if(state.vertical)style.push('vertical-align:'+state.vertical,'font-size:.75em');
    const text=esc(s);
    if(style.length){const prefix='<span style="'+style.join(';')+'">',last=runs.at(-1);if(last?.startsWith(prefix)&&last.endsWith('</span>'))runs[runs.length-1]=last.slice(0,-7)+text+'</span>';else runs.push(prefix+text+'</span>');}else runs.push(text);
  }
  function flushBytes() {
    if(!bytes.length)return;
    const cp=fonts.get(state.font)||state.cp;
    // Symbol and Wingdings list bullets have no Unicode code page; map the common ones.
    if(cp==='symbol'){write(bytes.map(b=>({0xb7:'•',0xa7:'▪',0xd8:'➢',0xfc:'✓'})[b]||String.fromCharCode(b)).join(''));bytes=[];return;}
    if(!decoderCache.has(cp)){try{decoderCache.set(cp,new TextDecoder(rtfCodePage(cp)));}catch{decoderCache.set(cp,new TextDecoder('windows-1252'));}}
    write(decoderCache.get(cp).decode(Uint8Array.from(bytes)));bytes=[];
  }
  function addByte(b) { if(fallback){fallback--;return;}if(!state.skip&&!state.picture)bytes.push(b); }
  function paragraphHtml() { const props=paraProps||{align:state.align,level:state.level};paraProps=null;const tag=props.level<6&&runs.length?'h'+(props.level+1):'p';const result='<'+tag+' style="text-align:'+props.align+'">'+(runs.join('')||'&nbsp;')+'</'+tag+'>';runs=[];return result; }
  function flushTable() { if(table.length){blocks.push('<table class="rtf-table"><tbody>'+table.join('')+'</tbody></table>');table=[];} }
  function finishParagraph() { const p=paragraphHtml();if(inTable)cellParagraphs.push(p);else{flushTable();blocks.push(p);} }
  function finishCell(){if(runs.length)cellParagraphs.push(paragraphHtml());cells.push(cellParagraphs.join(''));cellParagraphs=[];}
  function finishRow(){if(runs.length||cellParagraphs.length)finishCell();if(cells.length)table.push('<tr>'+cells.map(c=>'<td>'+c+'</td>').join('')+'</tr>');cells=[];cellParagraphs=[];inTable=false;}
  function finishPicture(p) {
    if(!p.type||!p.hex)return;
    const hex=p.hex.replace(/\s/g,'');if(!/^[0-9a-f]+$/i.test(hex)||hex.length%2)return;
    const arr=new Uint8Array(hex.length/2);for(let i=0;i<arr.length;i++)arr[i]=parseInt(hex.slice(i*2,i*2+2),16);
    const u=URL.createObjectURL(new Blob([arr],{type:p.type}));urls.push(u);
    paraProps={align:state.align,level:state.level};
    runs.push('<img src="'+esc(u)+'" alt="RTF 图片">');
  }
  // Footnote text is collected separately and listed after the body, like a printed page.
  function startFootnote(){outer={runs,blocks,cells,cellParagraphs,table,inTable,paraProps};runs=[];blocks=[];cells=[];cellParagraphs=[];table=[];inTable=false;paraProps=null;}
  function endFootnote(){if(inTable)finishRow();if(runs.length)finishParagraph();flushTable();footnotes.push(blocks.join(''));({runs,blocks,cells,cellParagraphs,table,inTable,paraProps}=outer);outer=null;}
  const control=/\\([a-z]+)(-?\d+)? ?/iy;
  const underlineWords=/^ul(?:d|dash|dashd|dashdd|db|hwave|ldash|th|thd|thdash|thdashd|thdashdd|thldash|uldbwave|w|wave)?$/;
  for(let i=0;i<source.length;) {
    const ch=source[i++];
    if(ch==='{'){flushBytes();stack.push(state);state={...state};continue;}
    if(ch==='}'){flushBytes();fallback=0;const parent=stack.pop();if(state.picture&&state.picture!==parent?.picture)finishPicture(state.picture);if(state.footnote&&!parent?.footnote)endFootnote();state=parent||{...defaults};continue;}
    if(ch==='\r'||ch==='\n')continue;
    if(ch!=='\\'){
      if(state.picture){state.picture.hex+=ch;continue;}
      addByte(ch.charCodeAt(0));continue;
    }
    const symbol=source[i];
    if(symbol==="'"){const h=source.slice(i+1,i+3);if(/^[0-9a-f]{2}$/i.test(h))addByte(parseInt(h,16));i+=3;continue;}
    if(/[{}\\]/.test(symbol||'')){addByte(symbol.charCodeAt(0));i++;continue;}
    if(symbol==='*'){flushBytes();if(/^\s*\\shppict(?![a-z])/i.test(source.slice(i+1))){i++;continue;}state.skip=true;i++;continue;}
    control.lastIndex=i-1;
    const m=control.exec(source);
    if(!m){
      i++;flushBytes();
      if(symbol==='\r'||symbol==='\n'){
        if(symbol==='\r'&&source[i]==='\n')i++;
        if(!state.skip){if(!inTable&&table.length)flushTable();finishParagraph();}
        continue;
      }
      if(fallback){fallback--;continue;}
      if(symbol==='~')write('\u00a0');else if(symbol==='-')write('\u00ad');else if(symbol==='_')write('\u2011');
      continue;
    }
    i=control.lastIndex;const k=m[1].toLowerCase(), n=m[2]==null?null:Number(m[2]);
    if(k==='bin'){i+=Math.max(0,n||0);continue;}
    if(state.picture){if(k==='pngblip')state.picture.type='image/png';if(k==='jpegblip')state.picture.type='image/jpeg';continue;}
    if(state.skip)continue;
    flushBytes();
    if(skipWords.has(k)){state.skip=true;continue;}
    if(k==='pict'){state.picture={type:'',hex:''};continue;}
    if(k==='footnote'&&!state.footnote){state.footnote=true;startFootnote();continue;}
    if(k==='chftn'){write(String(footnotes.length+1));continue;}
    if(k==='ansicpg'){state.cp=n;continue;}
    if(k==='f'){state.font=n;continue;}
    if(k==='uc'){state.uc=Math.max(0,n||0);continue;}
    if(k==='u'){write(String.fromCharCode((n||0)&65535));fallback=state.uc;continue;}
    if(k==='par'){if(!inTable&&table.length)flushTable();finishParagraph();continue;}
    if(k==='line'){runs.push('<br>');continue;}
    if(k==='tab'){write('\t');continue;}
    if(k==='trowd'){if(runs.length&&!inTable)finishParagraph();inTable=true;cells=[];cellParagraphs=[];continue;}
    if(k==='intbl'){inTable=true;continue;}
    if(k==='cell'){finishCell();continue;}
    if(k==='row'){finishRow();continue;}
    if(k==='pard'){state.align='left';state.level=9;continue;}
    if(k==='plain'){Object.assign(state,{b:false,i:false,u:false,strike:false,vertical:'',size:0,fg:0,bg:0});continue;}
    if(['b','i','strike'].includes(k)){state[k]=n!==0;continue;}
    if(k==='ulnone'){state.u=false;continue;}
    if(underlineWords.test(k)){state.u=n!==0;continue;}
    if(k==='fs'){state.size=n||0;continue;}
    if(k==='cf'){state.fg=n||0;continue;}
    if(k==='highlight'||k==='cb'){state.bg=n||0;continue;}
    if(k==='super'||k==='sub'||k==='nosupersub'){state.vertical=k==='super'?'super':k==='sub'?'sub':'';continue;}
    if(k==='outlinelevel'){state.level=Math.min(9,Math.max(0,n??9));continue;}
    if(['ql','qr','qc','qj'].includes(k)){state.align=({ql:'left',qr:'right',qc:'center',qj:'justify'})[k];continue;}
    const special={emdash:'—',endash:'–',bullet:'•',lquote:'‘',rquote:'’',ldblquote:'“',rdblquote:'”',enspace:' ',emspace:' '};
    if(special[k])write(special[k]);
  }
  flushBytes();if(outer)endFootnote();if(inTable)finishRow();if(runs.length){flushTable();finishParagraph();}flushTable();
  if(footnotes.length)blocks.push('<hr>',...footnotes.map(note=>'<div class="rtf-footnote">'+note+'</div>'));
  return {html:blocks.join('')||'<p></p>'};
}

export async function readRichDocument({blob,format}) {
  const objectUrls=[];
  try {
    let result;
    if(format==='rtf') result=await readRtf(blob,objectUrls);
    else {
      let zip;
      try { zip=await JSZip.loadAsync(await blob.arrayBuffer()); }
      catch { throw new Error('文件已损坏，或不是有效的 '+format.toUpperCase()+' 文件'); }
      if(format==='epub')result=await readEpub(zip,objectUrls);
      else if(format==='xlsx')result=await readXlsx(zip);
      else result=await readPptx(zip,objectUrls);
    }
    return {...result,objectUrls};
  } catch(error) { objectUrls.forEach(URL.revokeObjectURL);throw error; }
}
