import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
const catalog=JSON.parse(fs.readFileSync(new URL('../src/lib/i18n/messages.json',import.meta.url)));
const technical=new Set(['English','.aib','.proto.gz','.tachibk','/data/manga/en','JPEG','Komga','MANGARR_DB','MANGARR_MODE=worker','MANGARR_SERVER_URL','MANGARR_WORKER_KEY','SSL','WebP','en','env','gpu-box','hdd','/mnt/hdd','manga','https://auth.example.com','https://manga.example.com:25600','https://s3.example.com','https://…/index.min.json','keep','mangarr','openid','postgres://mangarr:secret@postgres:5432/mangarr?sslmode=disable','postgres://user:password@host:5432/database?sslmode=disable','preferred_username','px','us-east-1','v']);
const errors=[];
const shown=/^(title|label|placeholder|subtitle|help|aria-label|confirmLabel|message)$/;
// text built in code, like title={`Edit ${name}`} or toast.success("Saved"),
// needs t() as well; what a call returns is that call's business
function inCode(n,report){
 if(ts.isCallExpression(n)||ts.isJsxElement(n)||ts.isJsxSelfClosingElement(n)||ts.isJsxFragment(n))return;
 if(ts.isConditionalExpression(n)){inCode(n.whenTrue,report);inCode(n.whenFalse,report);return}
 if(ts.isBinaryExpression(n)&&/^[=!]==?$/.test(n.operatorToken.getText()))return;
 if(ts.isStringLiteral(n)||ts.isNoSubstitutionTemplateLiteral(n)){if(/[a-zA-Z]{2}/.test(n.text)&&!technical.has(n.text))report(n.text);return}
 if(ts.isTemplateExpression(n)&&/[a-zA-Z]{2}/.test([n.head,...n.templateSpans.map(s=>s.literal)].map(x=>x.text).join(' ')))report(n.getText());
 ts.forEachChild(n,c=>inCode(c,report));
}
function walk(dir){for(const e of fs.readdirSync(dir,{withFileTypes:true})){const p=path.join(dir,e.name);if(e.isDirectory())walk(p);else if(/\.tsx?$/.test(p)&&!/\.test\.|\.d\.ts$/.test(p)){
 const f=ts.createSourceFile(p,fs.readFileSync(p,'utf8'),ts.ScriptTarget.Latest,true,p.endsWith('x')?ts.ScriptKind.TSX:ts.ScriptKind.TS);
 const report=text=>errors.push(`${p}: untranslated text ${text}`);
 function visit(n){let value;
  if(ts.isJsxText(n))value=n.text.replace(/\s+/g,' ').trim();
  if(ts.isJsxAttribute(n)&&/^(title|label|placeholder|subtitle|help|aria-label|confirmLabel)$/.test(n.name.text)&&n.initializer&&ts.isStringLiteral(n.initializer))value=n.initializer.text;
  if(ts.isJsxAttribute(n)&&shown.test(n.name.text)&&n.initializer&&ts.isJsxExpression(n.initializer)&&n.initializer.expression)inCode(n.initializer.expression,report);
  if(ts.isCallExpression(n)&&/^toast\.(success|error|info|warning|fromError)$/.test(n.expression.getText(f)))n.arguments.forEach(a=>inCode(a,report));
  if(value&&/[a-zA-Z]/.test(value)&&!technical.has(value))errors.push(`${p}: untranslated literal ${value}`);
  ts.forEachChild(n,visit);
 }visit(f);
}}}
for(const [key,row]of Object.entries(catalog))for(const locale of ['ru','uk'])if(!row[locale])errors.push(`Missing ${locale}: ${key}`);
walk(new URL('../src',import.meta.url).pathname);
// The Tasks page shows the server's command names and descriptions translated
// (src/lib/names.ts), so every registered command needs both here. The server's
// code is missing when only web/ is mounted (scripts/gate-web.sh); CI has it.
const commands=new URL('../../internal/app',import.meta.url).pathname;
if(fs.existsSync(commands)){let found=0;
 for(const file of fs.readdirSync(commands))if(file.endsWith('.go')&&!file.endsWith('_test.go')){
  for(const [,name,description] of fs.readFileSync(path.join(commands,file),'utf8').matchAll(/jobs\.Definition\{Name: (?:"(\w+)"|\w+), Description: "([^"]*)"/g)){found++;
   const words=name&&name.replace(/([a-z0-9])([A-Z])/g,'$1 $2').toLowerCase();
   for(const key of [words&&words[0].toUpperCase()+words.slice(1),description])if(key&&!catalog[key])errors.push(`${file}: command text not translated: ${key}`);
  }}
 if(!found)errors.push('No commands found in internal/app: update the pattern in check-i18n.mjs');
}
if(errors.length){console.error(errors.join('\n'));process.exit(1)}
console.log(`Checked ${Object.keys(catalog).length} messages and static JSX coverage.`);
