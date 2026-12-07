// Public storefront extraction. No model calls, scripts, cookies, or credential forwarding.
import {json} from './backend.js';
import {authContext,readJson,readBounded,rpc,imageType} from './generations.js';
import {studioError} from './studio.js';
import {isSalesProduct} from '../assets/product-profiles.js';

const err=(code='STORE_READ')=>{throw Object.assign(new Error(code),{code});};

export function storeUrl(value,base){
 if(typeof value!=='string'||value.length>2000)err('STORE_URL');
 let u;try{u=new URL(value.includes('://')||base?value:'https://'+value,base);}catch{err('STORE_URL');}
 const h=u.hostname.toLowerCase();
 if(u.protocol!=='https:'||u.username||u.password||u.port||!h.includes('.')||h.endsWith('.')||/^[\d.]+$/.test(h)||h.includes(':')||/(^|\.)(localhost|local|internal|test|invalid|example|arpa|onion)$/.test(h)||h==='metadata.google.internal')err('STORE_URL');
 u.hash='';return u;
}

export function publicAddress(ip){
 if(ip.includes(':'))return /^2[0-9a-f]{3}:/i.test(ip)&&!/^2001:(?:0:|db8:|10:|20:|2:)/i.test(ip)&&!/^2002:/i.test(ip);
 const p=ip.split('.').map(Number);if(p.length!==4||p.some(x=>!Number.isInteger(x)||x<0||x>255))return false;
 const [a,b,c]=p;return !(a===0||a===10||a===127||a>=224||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&(b===168||b===0||b===2)||a===100&&b>=64&&b<=127||a===198&&(b===18||b===19||b===51&&c===100)||a===203&&b===0&&c===113);
}

export async function publicFetch(value,{request=fetch,max=2000000,types=['text/html','application/xhtml+xml']}={}){
 let u=storeUrl(value);const signal=AbortSignal.timeout(18000);
 for(let redirects=0;redirects<4;redirects++){
  const records=await Promise.all(['A','AAAA'].map(async type=>{const r=await request(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(u.hostname)}&type=${type}`,{headers:{accept:'application/dns-json'},signal});if(!r.ok)err();const d=JSON.parse(new TextDecoder().decode(await readBounded(r,32000)));return (d.Answer||[]).filter(x=>[1,28].includes(x.type)).map(x=>x.data);}));
  const ips=records.flat();if(!ips.length||ips.some(ip=>!publicAddress(ip)))err('STORE_URL');
  const response=await request(u.href,{redirect:'manual',headers:{accept:types.join(', '),'user-agent':'CreativeRush/1.0 (store import)'},signal});
  if([301,302,303,307,308].includes(response.status)){await response.body?.cancel();u=storeUrl(response.headers.get('location'),u);continue;}
  if(!response.ok||!types.includes(response.headers.get('content-type')?.split(';')[0].trim().toLowerCase())){await response.body?.cancel();err();}
  return {url:u.href,bytes:await readBounded(response,max)};
 }
 err();
}

const entities={
 amp:'&',quot:'"',apos:"'",lt:'<',gt:'>',nbsp:' ',
 aacute:'á',eacute:'é',iacute:'í',oacute:'ó',uacute:'ú',ntilde:'ñ',uuml:'ü',
 Aacute:'Á',Eacute:'É',Iacute:'Í',Oacute:'Ó',Uacute:'Ú',Ntilde:'Ñ',Uuml:'Ü',
 iquest:'¿',iexcl:'¡',mdash:'—',ndash:'–',rsquo:'’',lsquo:'‘',rdquo:'”',ldquo:'“',
 bull:'•',euro:'€',pound:'£',copy:'©',reg:'®',trade:'™'
};

function decode(s){
 return String(s||'').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,(all,n)=>{
  if(n[0]!=='#')return entities[n]??all;
  const c=n[1].toLowerCase()==='x'?parseInt(n.slice(2),16):Number(n.slice(1));
  return c>0&&c<=0x10ffff?String.fromCodePoint(c):'';
 });
}

export function plain(s,max=600){
 return decode(String(s||'').replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,' ').replace(/<[^>]*>/g,' ')).replace(/\s+/g,' ').trim().slice(0,max);
}

function attrs(tag){
 const a={};
 for(const m of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g))a[m[1].toLowerCase()]=decode(m[2]??m[3]??m[4]);
 return a;
}

const safeUrl=(v,base)=>{try{return storeUrl(v,base).href;}catch{return '';}};

function pictures(value,base){
 return [...new Set((Array.isArray(value)?value:[value]).map(x=>safeUrl(typeof x==='object'?x?.url||x?.contentUrl:x,base)).filter(Boolean))].slice(0,6);
}

function parseMeta(html){
 const meta={};
 for(const m of html.matchAll(/<meta\b[^>]*>/gi)){
  const a=attrs(m[0]);
  const k=(a.property||a.name||'').toLowerCase();
  if(k&&a.content!=null&&!meta[k])meta[k]=a.content;
 }
 return meta;
}

function parseJsonLd(html){
 const raw=[],flat=[];
 for(const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)){
  if(attrs(m[1]).type?.toLowerCase()!=='application/ld+json'||m[2].length>400000)continue;
  try{raw.push(JSON.parse(m[2]));}catch{}
 }
 for(let n=0;n<raw.length&&n<2500;n++){
  const x=raw[n];
  if(!x||typeof x!=='object')continue;
  if(Array.isArray(x)){raw.push(...x.slice(0,100));continue;}
  flat.push(x);
  for(const v of Object.values(x))if(v&&typeof v==='object')raw.push(v);
 }
 return flat;
}

function nodeTypes(node){
 return [node?.['@type']].flat().filter(Boolean);
}

function parsePriceNumber(raw){
 if(typeof raw==='number')return Number.isFinite(raw)&&raw>=0&&raw<1e8?raw:null;
 const s=String(raw||'').trim().replace(/\s+/g,'');
 if(!s||!/^\d/.test(s))return null;
 let norm=s;
 if(/^\d{1,3}(?:\.\d{3})+,\d{1,2}$/.test(norm))norm=norm.replace(/\./g,'').replace(',','.');
 else if(/^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(norm))norm=norm.replace(/,/g,'');
 else if(/^\d+,\d{1,2}$/.test(norm))norm=norm.replace(',','.');
 else norm=norm.replace(/,/g,'');
 const n=Number(norm);
 return Number.isFinite(n)&&n>=0&&n<1e8?Math.round(n*100)/100:null;
}

const CURRENCY_SYMBOLS={EUR:'€',GBP:'£',BRL:'R$',PEN:'S/'};
const SYMBOL_TO_CURRENCY={'mx$':'MXN','us$':'USD','ca$':'CAD','au$':'AUD','r$':'BRL','s/':'PEN','€':'EUR','£':'GBP'};

function formatPrice(amount,currency=''){
 const code=String(currency||'').trim().toUpperCase().replace(/[^A-Z]/g,'').slice(0,3);
 const sym=CURRENCY_SYMBOLS[code]||'$';
 const numStr=Number.isInteger(amount)
  ?amount.toLocaleString('en-US')
  :amount.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
 return {amount,currency:code,formatted:code?`${sym}${numStr} ${code}`:`${sym}${numStr}`};
}

function extractOfferPrice(offers){
 if(!offers)return null;
 const list=[offers].flat().filter(x=>x&&typeof x==='object');
 let zeroCandidate=null;
 for(const offer of list){
  const nested=offer.priceSpecification?[offer.priceSpecification].flat().find(s=>s&&typeof s==='object'&&(s.price!=null||s.minPrice!=null)):null;
  const rawVal=offer.price??offer.lowPrice??nested?.price??nested?.minPrice??offer.highPrice;
  const amount=parsePriceNumber(rawVal);
  if(amount===null)continue;
  const currency=offer.priceCurrency||nested?.priceCurrency||'';
  const entry=formatPrice(amount,currency);
  if(amount>0)return entry;
  if(!zeroCandidate)zeroCandidate=entry;
 }
 return zeroCandidate;
}

function extractPriceFromText(text){
 const s=String(text||'');
 if(!s)return null;
 const patterns=[
  // $499 MXN, MX$1,299.00 MXN, €39.99 EUR
  {re:/(MX\$|US\$|CA\$|AU\$|R\$|S\/|\$|€|£)\s*(\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*(MXN|USD|EUR|COP|ARS|CLP|PEN|GBP|CAD|BRL)\b/i,sym:1,num:2,cur:3},
  // MXN 499, USD $29.99
  {re:/\b(MXN|USD|EUR|COP|ARS|CLP|PEN|GBP|CAD|BRL)\s*(?:\$|€|£)?\s*(\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)\b/i,cur:1,num:2},
  // MX$499, US$29.99, €39.99, £29
  {re:/(MX\$|US\$|CA\$|AU\$|R\$|S\/|€|£)\s*(\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)/i,sym:1,num:2},
  // $499, $29.99, $1,299
  {re:/(?:^|[\s(:/-])\$\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)(?=$|[\s.,;)/\-+]|\/(?:mes|mo|month|a[ñn]o|year|user|usuario))/i,num:1},
  // 24 dólares / 499 pesos / 39 euros
  {re:/\b(\d{1,6}(?:[.,]\d{1,2})?)\s*(d[oó]lares|dollars|pesos(?:\s+mexicanos)?|euros)\b/i,num:1,wordCur:2}
 ];
 const pageCur=s.match(/\b(MXN|USD|EUR|COP|ARS|CLP|PEN|GBP|CAD|BRL)\b/)?.[1]?.toUpperCase()||'';
 for(const p of patterns){
  const m=s.match(p.re);
  if(!m)continue;
  const amount=parsePriceNumber(m[p.num]);
  if(amount===null||amount<=0)continue;
  let currency=p.cur?m[p.cur]:'';
  if(!currency&&p.sym)currency=SYMBOL_TO_CURRENCY[m[p.sym].toLowerCase()]||'';
  if(!currency&&p.wordCur){
   const w=m[p.wordCur].toLowerCase();
   currency=/d[oó]lar|dollar/.test(w)?'USD':/peso/.test(w)?'MXN':/euro/.test(w)?'EUR':'';
  }
  if(!currency&&pageCur)currency=pageCur;
  return formatPrice(amount,currency);
 }
 return null;
}

function extractPrice(nodes,meta,pageText,parsedProducts=[]){
 for(const x of nodes){
  if(x.offers){const p=extractOfferPrice(x.offers);if(p&&p.amount>0)return p;}
  if(nodeTypes(x).some(t=>['Offer','AggregateOffer'].includes(t))){const p=extractOfferPrice(x);if(p&&p.amount>0)return p;}
 }
 for(const p of parsedProducts||[]){
  if(p?.price&&typeof p.price.amount==='number')return p.price;
 }
 const metaAmt=parsePriceNumber(meta['product:price:amount']||meta['og:price:amount']);
 if(metaAmt!==null&&metaAmt>0)return formatPrice(metaAmt,meta['product:price:currency']||meta['og:price:currency']||'');
 const textPrice=extractPriceFromText(pageText);
 if(textPrice)return textPrice;
 for(const x of nodes){
  if(x.offers){const p=extractOfferPrice(x.offers);if(p)return p;}
 }
 return null;
}

function product(p,base,brand){
 const name=plain(p.name,120);if(!name)return null;
 const url=safeUrl(p.url||base,base);
 const price=p.price||extractOfferPrice(p.offers)||null;
 return {
  name,
  brand:plain(typeof p.brand==='string'?p.brand:p.brand?.name||brand,80),
  description:plain(p.description,600),
  sourceText:plain(p.sourceText||p.description,6000),
  url,
  images:pictures(p.image,base),
  ...(price?{price}:{})
 };
}

export function landingSource(html,url,title=''){
 // Tokenize enough HTML to suppress complete hidden/navigation subtrees. Do
 // not execute scripts or treat JSON-LD/recommended products as page copy.
 const cleaned=html.replace(/<!--[\s\S]*?-->/g,'').replace(/<(script|style|noscript|svg)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,'');
 const body=cleaned.match(/<main\b[^>]*>([\s\S]*?)<\/main\s*>/i)?.[1]||cleaned.match(/<body\b[^>]*>([\s\S]*?)<\/body\s*>/i)?.[1]||cleaned;
 const stack=[],parts=[],voids=new Set(['area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr']);
 for(const token of body.match(/<[^>]*>|[^<]+/g)||[]){
  if(token[0]!=='<'){if(!stack.some(x=>x.skip))parts.push(decode(token));continue;}
  const tag=token.match(/^<\/?\s*([\w:-]+)/)?.[1]?.toLowerCase();if(!tag)continue;
  if(/^<\//.test(token)){const index=stack.findLastIndex(x=>x.tag===tag);if(index>=0)stack.splice(index);}
  else if(!voids.has(tag)&&!token.endsWith('/>')){
   const a=attrs(token),skip=['head','nav','footer','aside','form','button','select'].includes(tag)||/\shidden(?:\s|=|>)/i.test(token)||a['aria-hidden']==='true'||/display\s*:\s*none|visibility\s*:\s*hidden/i.test(a.style||'')||/(?:product-recommendations|related-products|cookie-banner)/i.test(a.class||'');
   stack.push({tag,skip});
  }
  if(['p','div','section','article','li','h1','h2','h3','h4','br','tr','summary'].includes(tag))parts.push('\n');
 }
 const lines=[...new Set(parts.join('').split(/\n+/).map(s=>s.replace(/\s+/g,' ').trim()).filter(Boolean))];
 const text=lines.join('\n'),truncated=text.length>12000;
 return {url,title:plain(title,160),text:truncated?text.slice(0,8000)+'\n[…]\n'+text.slice(-3995):text,truncated};
}

const VOIDS=new Set(['area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr']);
const BOILERPLATE_HEADING=/^(?:men[uú]|menu|buscar|search|carrito|cart|iniciar\s+sesi[oó]n|login|sign\s+in|registrarse|sign\s+up|skip\s+to\s+content|cerrar|close|navegaci[oó]n|navigation|idioma|language)$/i;
const BOILERPLATE_LI=/^(?:inicio|home|nosotros|about(?:\s+us)?|contacto|contact(?:\s+us)?|blog|precios|pricing|t[eé]rminos(?:\s+y\s+condiciones)?|terms(?:\s+of\s+service)?|privacidad|aviso\s+de\s+privacidad|pol[ií]tica\s+de\s+(?:privacidad|cookies)|privacy\s+policy|cookie\s+policy|iniciar\s+sesi[oó]n|registrarse|mi\s+cuenta|carrito|sign\s+in|log\s+in|sign\s+up|my\s+account|cart|faq|preguntas\s+frecuentes)$/i;
const NOISE_IMG=/(?:favicon|sprite|pixel|tracker|beacon|1x1|spacer|blank|loader|spinner|icon|badge|avatar|emoji|flag|payment-icon|visa|mastercard)/i;

function pickSrcsetUrl(srcset){
 if(!srcset)return '';
 let bestUrl='',bestW=-1;
 for(const part of srcset.split(',')){
  const seg=part.trim().split(/\s+/);
  const candidate=seg[0];
  if(!candidate)continue;
  const wMatch=seg[1]?.match(/^(\d+)w$/i);
  const w=wMatch?Number(wMatch[1]):0;
  if(!bestUrl||w>bestW){bestUrl=candidate;bestW=w;}
 }
 return bestUrl;
}

function dedupePhotos(urls){
 const photos=new Map();
 for(const src of urls){
  let u;try{u=new URL(src);}catch{continue;}
  const key=u.origin+u.pathname,old=photos.get(key);
  if(!old||Number(u.searchParams.get('width')||0)>Number(new URL(old).searchParams.get('width')||0))photos.set(key,src);
 }
 return [...photos.values()].slice(0,6);
}

function extractPageStructure(html,url){
 const cleaned=String(html||'')
  .replace(/<!--[\s\S]*?-->/g,'')
  .replace(/<(script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,'');
 const body=cleaned.match(/<body\b[^>]*>([\s\S]*?)<\/body\s*>/i)?.[1]||cleaned;
 const stack=[],headingList=[],headingSeen=new Set(),h1s=[],benefitList=[],benefitSeen=new Set(),heroImgScored=[],textParts=[];
 let activeHeading=null;
 const liStack=[];

 const pushHeading=h=>{
  const text=h.parts.join('').replace(/\s+/g,' ').trim().slice(0,140);
  if(text.length<2||BOILERPLATE_HEADING.test(text))return;
  if(h.tag==='h1')h1s.push({text,isLogo:h.isLogo});
  const key=text.toLowerCase();
  if(!headingSeen.has(key)&&headingList.length<12){headingSeen.add(key);headingList.push(text);}
 };

 const pushLi=li=>{
  const raw=li.parts.join('').replace(/\s+/g,' ').trim();
  const text=raw.replace(/^[•·▪▸►✓✔✅⭐★\-–—]\s*/,'').trim().slice(0,220);
  if(text.length<8||BOILERPLATE_LI.test(text))return;
  if(li.anchorLen>=li.totalLen&&text.length<45&&!/[%$✓✔⭐0-9]/.test(text))return;
  const words=text.split(/\s+/).filter(Boolean);
  if(words.length<2&&!/[%$0-9]/.test(text))return;
  const key=text.toLowerCase();
  if(!benefitSeen.has(key)&&benefitList.length<10){benefitSeen.add(key);benefitList.push(text);}
 };

 for(const token of body.match(/<[^>]*>|[^<]+/g)||[]){
  const skipped=stack.some(x=>x.skip);
  if(token[0]!=='<'){
   if(skipped)continue;
   const decoded=decode(token);
   textParts.push(decoded);
   if(activeHeading)activeHeading.parts.push(decoded);
   const topLi=liStack.at(-1);
   if(topLi&&!topLi.paused){
    topLi.parts.push(decoded);
    const trimmedLen=decoded.replace(/\s+/g,' ').trim().length;
    topLi.totalLen+=trimmedLen;
    if(stack.some(x=>x.tag==='a'))topLi.anchorLen+=trimmedLen;
   }
   continue;
  }

  const tag=token.match(/^<\/?\s*([\w:-]+)/)?.[1]?.toLowerCase();
  if(!tag)continue;
  const isClose=/^<\//.test(token);

  if(isClose){
   const idx=stack.findLastIndex(x=>x.tag===tag);
   if(idx>=0){
    const popped=stack.splice(idx);
    for(const item of popped){
     if(item.heading&&activeHeading===item.heading){pushHeading(activeHeading);activeHeading=null;}
     if(item.li){
      const liIdx=liStack.lastIndexOf(item.li);
      if(liIdx>=0)liStack.splice(liIdx,1);
      pushLi(item.li);
     }
     if((item.tag==='ul'||item.tag==='ol')&&liStack.length){
      const parentLi=liStack.at(-1);
      if(parentLi&&parentLi.nestedDepth>0){parentLi.nestedDepth--;if(parentLi.nestedDepth===0)parentLi.paused=false;}
     }
    }
   }
   if(['p','div','section','article','li','h1','h2','h3','h4','br','tr','summary'].includes(tag))textParts.push('\n');
   if(activeHeading)activeHeading.parts.push(' ');
   if(liStack.length&&!liStack.at(-1).paused)liStack.at(-1).parts.push(' ');
   continue;
  }

  const a=attrs(token);
  const classId=(a.class||'')+' '+(a.id||'');
  const isSelfClosing=VOIDS.has(tag)||token.endsWith('/>');

  if(!skipped&&tag==='img'&&!stack.some(x=>x.listNoise)){
   const candidate=pickSrcsetUrl(a.srcset)||a['data-src']||a['data-lazy-src']||a.src||'';
   const href=safeUrl(candidate,url);
   const w=Number(a.width||0),h=Number(a.height||0);
   const isTiny=(w>0&&w<120)||(h>0&&h<120);
   const badExt=/\.(?:svg|ico|gif)(?:$|\?)/i.test(href);
   const isLogo=/\blogo\b/i.test(classId+' '+(a.alt||'')+' '+href);
   if(href&&!isTiny&&!badExt&&!NOISE_IMG.test(href)&&!NOISE_IMG.test(classId)){
    const score=(/\bhero\b|banner|featured|product/i.test(classId+' '+(a.alt||''))?3:0)+(w>=400?2:0)-(isLogo?4:0);
    heroImgScored.push({href,score});
   }
  }

  if(['p','div','section','article','li','h1','h2','h3','h4','br','tr','summary'].includes(tag))textParts.push('\n');
  if(activeHeading)activeHeading.parts.push(' ');
  if(liStack.length&&!liStack.at(-1).paused)liStack.at(-1).parts.push(' ');

  if(isSelfClosing)continue;

  const skip=['head','nav','footer','aside','form','button','select','dialog'].includes(tag)
   ||/\shidden(?:\s|=|>)/i.test(token)
   ||a['aria-hidden']==='true'
   ||/display\s*:\s*none|visibility\s*:\s*hidden/i.test(a.style||'')
   ||/(?:product-recommendations|related-products|cookie-banner|site-footer|site-nav|cart-drawer|breadcrumb|pagination)/i.test(classId);

  const listNoise=['menu','menubar','navigation','tablist'].includes((a.role||'').toLowerCase())
   ||/(?:^|[\s_-])(nav|navbar|menu|submenu|dropdown|breadcrumb|pagination|social|footer|cart|lang|language|currency|share|tabs)(?:$|[\s_-])/i.test(classId);

  let headingObj=null;
  if(!skipped&&!skip&&['h1','h2','h3'].includes(tag)&&!activeHeading){
   headingObj={tag,parts:[],isLogo:/\blogo\b/i.test(classId)};
   activeHeading=headingObj;
  }

  if((tag==='ul'||tag==='ol')&&liStack.length){
   const parentLi=liStack.at(-1);
   parentLi.nestedDepth++;
   parentLi.paused=true;
  }

  let liObj=null;
  if(!skipped&&!skip&&tag==='li'&&!stack.some(x=>x.listNoise)&&!listNoise){
   liObj={parts:[],totalLen:0,anchorLen:0,paused:false,nestedDepth:0};
   liStack.push(liObj);
  }

  stack.push({tag,skip,listNoise,heading:headingObj,li:liObj});
 }

 const visibleLines=[...new Set(textParts.join('').split(/\n+/).map(s=>s.replace(/\s+/g,' ').trim()).filter(Boolean))];
 const h1=(h1s.find(x=>!x.isLogo)||h1s[0])?.text||'';
 heroImgScored.sort((a,b)=>b.score-a.score);
 const heroImages=dedupePhotos(heroImgScored.filter(x=>x.score>-3).map(x=>x.href));

 return {h1,headings:headingList,benefits:benefitList,heroImages,visibleLines,visibleText:visibleLines.join('\n')};
}

const TRUST_RULES=[
 {re:/\b((?:garant[ií]a(?:\s+de\s+[\w\sáéíóúñ-]{1,30})?|satisfacci[oó]n\s+garantizada|money[\s-]?back(?:\s+guarantee)?|warranty|guarantee|sin\s+riesgo|risk[\s-]?free))\b/i},
 {re:/\b((?:devoluci[oó]n(?:es)?(?:\s+(?:gratis|en\s+\d+\s+d[ií]as|sin\s+costo))?|reembolso(?:\s+(?:completo|garantizado|del\s+100%))?|free\s+returns?|cambios?\s+gratis|(?:15|30|45|60|90)\s*d[ií]as(?:\s+de\s+(?:garant[ií]a|devoluci[oó]n|prueba))?|30[\s-]?day\s+(?:guarantee|trial|returns?)))\b/i},
 {re:/\b((?:env[ií]os?\s+gratis(?:\s+a\s+todo\s+[\w\sáéíóúñ]{1,20})?|env[ií]o\s+(?:express|r[aá]pido|en\s+24\s*h(?:oras)?)|free\s+(?:shipping|delivery)|entrega\s+en\s+24\s*h(?:oras)?))\b/i},
 {re:/\b((?:(?:aprobado|avalado|certificado|registrado)\s+por\s+(?:la\s+)?(?:FDA|COFEPRIS|ISO\s*\d*)|FDA(?:\s+(?:approved|cleared|registered))?|COFEPRIS|ISO\s*\d{4,5}|SOC\s*2|HIPAA|GDPR|GMP|dermatol[oó]gicamente\s+probado|cl[ií]nicamente\s+probado|clinically\s+proven|especialistas\s+certificados|m[eé]dicos\s+certificados))\b/i},
 {re:/\b((?:100%\s+(?:natural|org[aá]nico|organico|puro|mexicano)|org[aá]nico|organico|organic|sin\s+az[uú]car|sugar[\s-]?free|sin\s+gluten|gluten[\s-]?free|vegano|vegan|cruelty[\s-]?free|libre\s+de\s+crueldad|hipoalerg[eé]nico|sin\s+parabenos|hecho\s+en\s+m[eé]xico))\b/i},
 {re:/\b((?:\d\.\d\s*\/\s*5(?:\s*\([^)]{1,30}\))?|5\s+estrellas|5[\s-]?star|\+\s*\d[\d.,]*\s*(?:clientes|pacientes|rese[ñn]as|usuarios|empresas|equipos)(?:\s+\w+)?))\b/i},
 {re:/\b((?:pago\s+seguro|compra\s+segura|meses\s+sin\s+intereses|pago\s+contra\s+entrega|cancela\s+cuando\s+quieras|cancel\s+anytime|prueba\s+gratis(?:\s+de\s+\d+\s+d[ií]as)?|free\s+trial(?:\s+for\s+\d+\s+days)?|sin\s+tarjeta(?:\s+de\s+cr[eé]dito)?|no\s+credit\s+card))\b/i}
];

function extractTrustSignals(nodes,textSources=[]){
 const signals=[];
 const add=raw=>{
  const clean=plain(raw,120).replace(/^[\s\-•·▪–—,:;]+|[\s\-•·▪–—,:;]+$/g,'');
  if(clean.length<3)return;
  const low=clean.toLowerCase();
  if(signals.some(s=>s.toLowerCase()===low||s.toLowerCase().includes(low)))return;
  // Replace shorter substring signal if the new signal is strictly richer (e.g. "Garantía de 30 días" > "30 días")
  const subIdx=signals.findIndex(s=>low.includes(s.toLowerCase()));
  if(subIdx>=0){signals[subIdx]=clean;return;}
  if(signals.length<10)signals.push(clean);
 };

 // 1. Structured JSON-LD ratings, return policy, awards
 for(const x of nodes){
  const rating=x.aggregateRating||(nodeTypes(x).includes('AggregateRating')?x:null);
  if(rating&&rating.ratingValue!=null){
   const val=String(rating.ratingValue).trim();
   const best=String(rating.bestRating||5).trim();
   const count=rating.reviewCount??rating.ratingCount;
   add(count!=null?`${val}/${best} (${count} reseñas)`:`${val}/${best} valoración`);
  }
  const ret=x.hasMerchantReturnPolicy;
  if(ret&&typeof ret==='object'&&ret.merchantReturnDays){
   add(`Devolución en ${ret.merchantReturnDays} días`);
  }
  if(typeof x.award==='string')add(x.award);
 }

 // 2. Textual trust cues from benefits, headings, descriptions, and page text
 const chunks=[];
 for(const src of textSources){
  if(!src)continue;
  for(const part of String(src).split(/\n+|(?<=[.!?])\s+|\s+[|•]\s+/)){
   const t=part.trim();
   if(t)chunks.push(t);
  }
 }
 for(const chunk of chunks){
  for(const rule of TRUST_RULES){
   const m=chunk.match(rule.re);
   if(!m)continue;
   const candidate=chunk.length<=85?chunk:m[1];
   add(candidate);
  }
  if(signals.length>=10)break;
 }

 return signals;
}

function toCrispSummary(raw,maxChars=320){
 const clean=plain(raw,800);
 if(!clean)return '';
 const sentences=clean.split(/(?<=[.!?])\s+/).filter(Boolean);
 let out=sentences[0]||'';
 if(sentences.length>1&&(out.length<140||out.length+sentences[1].length+1<=maxChars)){
  const combined=out+' '+sentences[1];
  if(combined.length<=maxChars)out=combined;
 }
 if(out.length>maxChars)out=out.slice(0,maxChars-1).replace(/\s+\S*$/,'')+'…';
 return out;
}

function extractSummary(parsedProducts,meta,visibleLines,title){
 const productDesc=parsedProducts?.[0]?.description||'';
 if(productDesc.length>=25)return toCrispSummary(productDesc);
 const metaDesc=meta.description||meta['og:description']||meta['twitter:description']||'';
 if(metaDesc.length>=20)return toCrispSummary(metaDesc);
 const titleLow=String(title||'').toLowerCase();
 const bodyLines=visibleLines.filter(l=>l.length>=25&&l.toLowerCase()!==titleLow).slice(0,3);
 return toCrispSummary(bodyLines.join(' '))||toCrispSummary(productDesc||metaDesc);
}

const SAAS_PATTERNS=[
 /\bsaas\b/i,
 /\b(?:software|plataforma|platform)\b/i,
 /\b(?:dashboard|panel\s+de\s+control|workspace)\b/i,
 /\b(?:api|webhooks?|integraciones|integrations?)\b/i,
 /\b(?:prueba\s+gratis|free\s+trial|empieza\s+gratis|start\s+free|sign\s+up\s+free|crear\s+cuenta\s+gratis)\b/i,
 /\b(?:agendar?\s+demo|solicita\s+(?:una\s+)?demo|book\s+a?\s*demo|request\s+a?\s*demo)\b/i,
 /\b(?:automatiza(?:ci[oó]n)?|workflows?|crm|erp|analytics|cloud)\b/i,
 /\b(?:plan\s+(?:pro|starter|business|enterprise)|\/\s*(?:mes|month|user|usuario))\b/i
];

function classifyPageType({url,nodes,meta,parsedProducts,links,shopify,textBundle,price}){
 let pathname='';
 try{pathname=new URL(url).pathname;}catch{}
 const hasProductSchema=nodes.some(x=>nodeTypes(x).includes('Product'));
 const hasSaasSchema=nodes.some(x=>nodeTypes(x).some(t=>['SoftwareApplication','WebApplication'].includes(t)));
 const hasServiceSchema=nodes.some(x=>nodeTypes(x).some(t=>['Service','LocalBusiness','MedicalClinic','Dentist','Restaurant','BarberShop','HairSalon','HealthAndBeautyBusiness','ProfessionalService','LegalService','FinancialService','FoodEstablishment'].includes(t)));
 const isProductUrl=/\/(?:products|product|producto|productos|item|p)\/[^/]+/i.test(pathname);
 const isCatalogUrl=/\/(?:collections|collection|categoria|categorias|category|shop|tienda|catalogo|catalog|search)(?:\/|$)/i.test(pathname);

 if((parsedProducts?.length||0)>1||(links?.length||0)>=2&&!hasProductSchema&&!isProductUrl)return 'store_catalog';
 if(isCatalogUrl&&!hasProductSchema&&!isProductUrl)return 'store_catalog';
 if(hasProductSchema||meta['og:type']==='product'||isProductUrl)return 'product_page';
 if(shopify&&(!parsedProducts?.length||parsedProducts.length>1))return 'store_catalog';
 if(hasSaasSchema)return 'saas_app';

 const saasHits=SAAS_PATTERNS.reduce((n,re)=>n+(re.test(textBundle)?1:0),0);
 if(saasHits>=2&&!hasServiceSchema)return 'saas_app';

 if(price&&/(?:agregar\s+al\s+carrito|a[ñn]adir\s+al\s+carrito|add\s+to\s+cart|comprar\s+ahora|buy\s+now)/i.test(textBundle)&&!hasServiceSchema)return 'product_page';
 return 'service_landing';
}

function buildPromptContext(ctx,url,parsedProducts=[]){
 const MAX=1800;
 const assemble=(hLim,bLim,tLim)=>{
  const lines=['## Contexto del Sitio Web'];
  if(ctx.brand)lines.push(`- Marca: ${ctx.brand}`);
  if(ctx.title)lines.push(`- Título: ${ctx.title}`);
  lines.push(`- Tipo de página: ${ctx.pageType}`);
  if(url)lines.push(`- URL: ${url}`);
  if(ctx.price?.formatted)lines.push(`- Precio: ${ctx.price.formatted}`);
  if(ctx.summary)lines.push(`- Resumen: ${ctx.summary}`);

  const hSlice=ctx.headings.slice(0,hLim);
  if(hSlice.length){
   lines.push('','### Secciones clave');
   for(const h of hSlice)lines.push(`- ${h}`);
  }
  const bSlice=ctx.benefits.slice(0,bLim);
  if(bSlice.length){
   lines.push('','### Beneficios y características');
   for(const b of bSlice)lines.push(`- ${b}`);
  }
  const tSlice=ctx.trustSignals.slice(0,tLim);
  if(tSlice.length){
   lines.push('','### Señales de confianza');
   for(const t of tSlice)lines.push(`- ${t}`);
  }
  if(ctx.pageType==='store_catalog'&&(parsedProducts?.length||0)>1){
   const names=parsedProducts.slice(0,6).map(p=>p.name).filter(Boolean);
   if(names.length)lines.push('','### Productos destacados',`- ${names.join(' · ')}`);
  }
  return lines.join('\n').trim();
 };

 let hLim=ctx.headings.length,bLim=ctx.benefits.length,tLim=ctx.trustSignals.length;
 let out=assemble(hLim,bLim,tLim);
 while(out.length>MAX&&(hLim>3||bLim>3||tLim>3)){
  if(hLim>=bLim&&hLim>3)hLim--;
  else if(bLim>=tLim&&bLim>3)bLim--;
  else if(tLim>3)tLim--;
  else break;
  out=assemble(hLim,bLim,tLim);
 }
 if(out.length>MAX)out=out.slice(0,MAX-1).replace(/\s+\S*$/,'')+'…';
 return out;
}

function extractProductLinks(html,url){
 const links=[];
 let baseOrigin='';
 try{baseOrigin=new URL(url).origin;}catch{return links;}
 for(const m of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)){
  const a=attrs(m[1]),href=safeUrl(a.href,url);
  if(href&&new URL(href).origin===baseOrigin&&/\/(?:products|product|producto)\/[^/?#]+/.test(new URL(href).pathname)&&!links.some(x=>x.url===href)){
   links.push({name:plain(m[2],120)||decode(new URL(href).pathname.split('/').filter(Boolean).at(-1)).replace(/-/g,' '),url:href,images:[]});
  }
  if(links.length>=12)break;
 }
 return links;
}

export function extractWebsiteContext(html,url,parsedProducts=[]){
 const sourceHtml=String(html||'');
 const meta=parseMeta(sourceHtml);
 const nodes=parseJsonLd(sourceHtml);
 const rawTitle=plain(sourceHtml.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1],160);
 const structure=extractPageStructure(sourceHtml,url);
 const links=extractProductLinks(sourceHtml,url);
 const shopify=/cdn\.shopify\.com|Shopify\.shop/.test(sourceHtml);

 let brand=plain(meta['og:site_name'],80);
 if(!brand){
  for(const x of nodes){
   if(nodeTypes(x).some(t=>['Organization','OnlineStore','WebSite','LocalBusiness','SoftwareApplication'].includes(t))&&x.name){
    brand=plain(x.name,80);break;
   }
  }
 }
 if(!brand&&parsedProducts?.[0]?.brand)brand=plain(parsedProducts[0].brand,80);
 if(!brand){try{brand=new URL(url).hostname.replace(/^www\./,'');}catch{brand='';}}

 const title=plain(structure.h1||meta['og:title']||rawTitle||parsedProducts?.[0]?.name||brand,160);
 const price=extractPrice(nodes,meta,structure.visibleText,parsedProducts);
 const summary=extractSummary(parsedProducts,meta,structure.visibleLines,title);
 const trustSignals=extractTrustSignals(nodes,[
  ...structure.benefits,
  ...structure.headings,
  parsedProducts?.[0]?.description||'',
  meta.description||meta['og:description']||'',
  structure.visibleText
 ]);
 const textBundle=[title,summary,meta.description||'',...structure.headings,...structure.benefits,structure.visibleText.slice(0,4000)].join('\n');
 const pageType=classifyPageType({url,nodes,meta,parsedProducts,links,shopify,textBundle,price});

 const ctx={
  brand,
  title,
  price,
  summary,
  headings:structure.headings,
  benefits:structure.benefits,
  trustSignals,
  pageType
 };
 ctx.promptContext=buildPromptContext(ctx,url,parsedProducts);
 return ctx;
}

function buildFallbackProduct({url,brand,meta,title,structure,landing,websiteContext}){
 const name=meta['og:title']||title||structure.h1||brand;
 const description=meta.description||meta['og:description']||websiteContext.summary||landing.text.slice(0,600);
 const sourceText=description&&landing.text&&!landing.text.startsWith(description)
  ?`${description}\n${landing.text}`
  :(landing.text||description);
 const images=[meta['og:image'],meta['twitter:image'],...structure.heroImages].filter(Boolean);
 return product({name,description,sourceText,image:images,price:websiteContext.price},url,brand);
}

export function parseStore(html,url,{sales=false}={}){
 const meta=parseMeta(html);
 const title=plain(html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1],120);
 const nodes=parseJsonLd(html);
 let brand=plain(meta['og:site_name'],80);
 const products=[];
 for(const x of nodes){
  const types=nodeTypes(x);
  if(types.some(t=>['Organization','OnlineStore','WebSite','LocalBusiness'].includes(t))&&!brand)brand=plain(x.name,80);
  if(types.includes('Product')){const p=product(x,url,brand);if(p)products.push(p);}
 }
 if(!products.length&&(meta['og:type']==='product'||/\/(?:products|product|producto)\/[^/]+/.test(new URL(url).pathname))){
  const p=product({name:meta['og:title']||title,description:meta.description||meta['og:description'],image:meta['og:image']},url,brand);
  if(p)products.push(p);
 }
 const links=extractProductLinks(html,url);
 const shopify=/cdn\.shopify\.com|Shopify\.shop/.test(html);
 const landing=landingSource(html,url,meta['og:title']||title);
 const structure=extractPageStructure(html,url);
 const isCatalogPath=/\/(collections|search|blogs)(\/|$)/i.test(new URL(url).pathname);

 // Service/direct-response landings (non-Shopify or sales mode) may not publish
 // a Product schema. A catalogue still asks the user to pick a product first.
 if((!shopify||sales)&&!products.length&&!links.length&&landing.text.length>40&&!isCatalogPath){
  const previewCtx=extractWebsiteContext(html,url,[]);
  const fallback=buildFallbackProduct({url,brand,meta,title,structure,landing,websiteContext:previewCtx});
  if(fallback)products.push(fallback);
 }

 // JSON-LD often repeats one product for every size and places its photo only
 // on the variants. Merge that page into one usable product, keeping the largest
 // published version of each photo instead of a 100px thumbnail.
 const pageUrl=new URL(url);
 const grouped=new Map();
 for(const p of products.slice(0,30)){
  const pu=new URL(p.url);
  const samePage=pu.origin===pageUrl.origin&&pu.pathname===pageUrl.pathname;
  const groupKey=samePage?pu.origin+pu.pathname:p.url;
  const previous=grouped.get(groupKey);
  grouped.set(groupKey,previous?{
   ...previous,
   url:p.url.length<previous.url.length?p.url:previous.url,
   name:p.name.length<previous.name.length?p.name:previous.name,
   description:previous.description||p.description,
   sourceText:previous.sourceText||p.sourceText,
   price:previous.price||p.price,
   images:[...previous.images,...p.images]
  }:p);
 }

 const interim=[...grouped.values()].slice(0,12).map(p=>{
  const isPage=new URL(p.url).origin===pageUrl.origin&&new URL(p.url).pathname===pageUrl.pathname;
  const description=p.description||(isPage?plain(meta.description||meta['og:description'],600):'');
  const rawImgs=p.images.length?p.images:(isPage?pictures([meta['og:image'],meta['twitter:image'],...structure.heroImages],url):[]);
  return {
   ...p,
   description,
   sourceText:p.sourceText||description,
   ...(sales&&isPage?{salesSource:landing}:{}),
   images:dedupePhotos(rawImgs)
  };
 });

 const websiteContext=extractWebsiteContext(html,url,interim);
 const unique=interim.map(p=>{
  const isPage=new URL(p.url).origin===pageUrl.origin&&new URL(p.url).pathname===pageUrl.pathname;
  return isPage?{...p,adContext:websiteContext.promptContext}:p;
 });

 return {
  url,
  brand:brand||pageUrl.hostname.replace(/^www\./,''),
  products:unique,
  links,
  shopify,
  websiteContext
 };
}

export async function inspectStore(value,request=fetch,{sales=false}={}){
 const page=await publicFetch(value,{request});
 const html=new TextDecoder().decode(page.bytes);
 const result=parseStore(html,page.url,{sales});
 if(!result.products.length&&result.shopify){
  try{
   const r=await publicFetch(new URL('/products.json?limit=12',page.url).href,{request,types:['application/json']});
   const data=JSON.parse(new TextDecoder().decode(r.bytes));
   result.products=(data.products||[]).slice(0,12).map(p=>product({
    name:p.title,
    description:p.body_html,
    brand:p.vendor,
    url:new URL('/products/'+encodeURIComponent(p.handle),page.url).href,
    image:p.images?.map(x=>x.src),
    offers:p.variants?.[0]?.price?{price:p.variants[0].price}:undefined
   },page.url,result.brand)).filter(Boolean);
   if(result.products.length)result.websiteContext=extractWebsiteContext(html,page.url,result.products);
  }catch{/* Product links remain available when a storefront disables its catalogue. */}
 }
 if(!result.products.length)result.products=result.links;
 if(!result.products.length&&result.shopify&&!sales&&!/\/(collections|search|blogs)(\/|$)/i.test(new URL(page.url).pathname)){
  const meta=parseMeta(html);
  const title=plain(html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1],120);
  const landing=landingSource(html,page.url,meta['og:title']||title);
  if(landing.text.length>40){
   const structure=extractPageStructure(html,page.url);
   const fallback=buildFallbackProduct({url:page.url,brand:result.brand,meta,title,structure,landing,websiteContext:result.websiteContext});
   if(fallback)result.products=[{...fallback,images:dedupePhotos(fallback.images),adContext:result.websiteContext.promptContext}];
  }
 }
 result.products=result.products.map(p=>({...p,brand:p.brand||result.brand}));
 delete result.links;
 delete result.shopify;
 return result;
}

const enc=new TextEncoder();
async function key(env){return crypto.subtle.importKey('raw',enc.encode('store-image-v1:'+env.SUPABASE_SERVICE_ROLE_KEY),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);}
export async function imageToken(url,user,env){const payload=btoa(JSON.stringify({url,user,assetId:crypto.randomUUID(),expires:Date.now()+1800000}));const sig=await crypto.subtle.sign('HMAC',await key(env),enc.encode(payload));return payload+'.'+btoa(String.fromCharCode(...new Uint8Array(sig)));}
export async function tokenData(token,user,env){try{if(typeof token!=='string'||token.length>6000)err();const [p,s,...rest]=token.split('.');if(rest.length||!await crypto.subtle.verify('HMAC',await key(env),Uint8Array.from(atob(s),c=>c.charCodeAt(0)),enc.encode(p)))err();const d=JSON.parse(atob(p));if(d.user!==user||d.expires<Date.now())err();storeUrl(d.url);return d;}catch{err('STORE_IMAGE');}}

export async function postStoreImport(context){try{
 const {db,user}=await authContext(context),b=await readJson(context.request,10000);
 if(b.action==='image'){
  const t=await tokenData(b.token,user.id,context.env);
  const find=()=>db.from('studio_assets').select('*').eq('user_id',user.id).eq('id',t.assetId).maybeSingle();const old=await find();if(old.error)throw old.error;if(old.data)return json({asset:old.data});
  const r=await publicFetch(t.url,{max:6291456,types:['image/jpeg','image/png','image/webp']});const [mime,ext]=imageType(r.bytes),bucket='generation-references',path=`${user.id}/${t.assetId}.${ext}`;
  const up=await db.storage.from(bucket).upload(path,r.bytes,{contentType:mime,upsert:false});if(up.error){const again=await find();if(again.data)return json({asset:again.data});err('STORE_IMAGE');}
  try{const asset=await rpc(db,'studio_write',{p_user_id:user.id,p_action:'register_asset',p_id:t.assetId,p_data:{kind:'image',name:'Producto de la tienda',bucket,storage_path:path,mime_type:mime,size_bytes:r.bytes.length,duration_seconds:null}});return json({asset});}catch(e){await db.storage.from(bucket).remove([path]);throw e;}
 }
 if(b.action!=='inspect')err('STORE_URL');
 const result=await inspectStore(b.url,fetch,{sales:isSalesProduct(b)});
 for(const p of result.products)p.images=await Promise.all((p.images||[]).map(async url=>({url,token:await imageToken(url,user.id,context.env)})));
 return json(result);
 }catch(e){const messages={STORE_URL:'Pega un enlace HTTPS público de tu tienda o producto.',STORE_READ:'No pudimos leer esa página. Prueba el enlace directo del producto o completa la ficha manualmente.',STORE_IMAGE:'No pudimos guardar esa foto. Vuelve a leer la tienda o sube una foto del producto.'};return messages[e.code]?json({code:e.code,error:messages[e.code]},422):studioError(e);}}
