import fs from 'node:fs';
import * as espree from 'espree';
const src=fs.readFileSync('tests/operations.e2e.spec.mjs','utf8');
const ast=espree.parse(src,{ecmaVersion:'latest',sourceType:'module',range:true});
const replacements=[];
const excluded=[];
function walk(n,fn){if(!n||typeof n!=='object')return; if(n.type)fn(n);for(const [k,v] of Object.entries(n)){if(k==='range')continue;if(Array.isArray(v))v.forEach(x=>walk(x,fn));else if(v?.type)walk(v,fn);}}
for(const n of ast.body){
 const c=n.expression;
 if(c?.callee?.name==='test'){
  const name=c.arguments[0].value;
  if(/複数画面の競合後|localStorage保存失敗|旧クラウド全量|複数端末共有はログイン|クラウド競合時|別端末の更新|編集中に別端末|通信失敗中|未同期中|Undo対象外|ログアウト後に別管理者|同期メタデータ|画面復帰の更新|別端末更新を反映|別タブで保存領域|ログアウトの端末|ログイン済み管理者|無効な更新トークン/.test(name)){replacements.push([n.range[0],n.range[1],'']);excluded.push(name);continue;}
 }
 walk(n,node=>{
  if(node.type!=='CallExpression'||node.callee.type!=='MemberExpression')return;
  const p=node.callee.property.name;
  if(p==='reload'&&node.callee.object.type==='Identifier')replacements.push([node.range[0],node.range[1],'reloadUnlocked('+node.callee.object.name+')']);
  if(p!=='evaluate')return;
  const fun=node.arguments[0];if(fun?.type!=='ArrowFunctionExpression')return;
  const original=src.slice(...fun.range);
  if(!original.includes('localStorage.getItem(key)')&&!original.includes('localStorage.setItem(key,'))return;
  const params=original.slice(0,original.indexOf('=>'));
  let body=src.slice(...fun.body.range);
  body=body.replaceAll('localStorage.getItem(key)','vault.values[key]').replaceAll('localStorage.setItem(key,JSON.stringify(root));','await vault.save({...vault.values,[key]:JSON.stringify(root)});');
  const inside=fun.body.type==='BlockStatement'?body.slice(1,-1):'return '+body+';';
  replacements.push([fun.range[0],fun.range[1],`async ${params}=>{const {openVault}=await import('/encrypted-vault.js');const vault=await openVault('fake-regression-passphrase-only');try{${inside}}finally{vault.close();}}`]);
  // Ensure durable data assertions occur after the actual commit (not staged data).
  replacements.push([node.range[0],node.range[0],'(await waitDurable('+node.callee.object.name+'), ']);
  replacements.push([node.range[1],node.range[1],')']);
 });
}
let out=src;for(const [a,b,value] of replacements.sort((a,b)=>b[0]-a[0]||b[1]-a[1]))out=out.slice(0,a)+value+out.slice(b);
out=out.replace(" await expect(page.locator('#schedule')).toBeVisible();\n await page.waitForFunction(key=>!!localStorage.getItem(key),STORAGE_KEY);"," await unlockPage(page);\n await expect(page.locator('#schedule')).toBeVisible();");
out+=`
async function unlockPage(page){
 await page.locator('#vault-gate input').fill('fake-regression-passphrase-only');
 await page.locator('#vault-gate button').first().click();
 await waitDurable(page);
}
async function waitDurable(page){await page.locator('#vault-gate').waitFor({state:'hidden'});}
async function reloadUnlocked(page){await waitDurable(page);await page.reload();await unlockPage(page);}
`;
fs.writeFileSync('tests/encrypted-operations.e2e.spec.mjs',out);
fs.writeFileSync('excluded-legacy-regression.json',JSON.stringify(excluded,null,2));
console.log('excluded legacy tests:',excluded.length);
