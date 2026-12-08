import { test, expect } from '@playwright/test';

const GB=1024**3;

test('root folders show their storage, and a new folder can go on a new S3 storage',async({page})=>{
 const storages:any[]=[
  {id:9,name:"This server's disk",kind:'local',root:'/',primary:true,locked:false,endpoint:'',publicEndpoint:'',region:'',bucket:'',prefix:'',accessKey:'',pathStyle:false,rootFolders:1,ok:true},
  {id:1,name:'Home bucket',kind:'s3',root:'/.storage/1',primary:false,locked:false,endpoint:'https://s3.example.com',publicEndpoint:'',region:'us-east-1',bucket:'manga',prefix:'library',accessKey:'AK',pathStyle:true,rootFolders:1,ok:true},
  {id:2,name:'Offsite',kind:'s3',root:'/.storage/2',primary:false,locked:false,endpoint:'',publicEndpoint:'',region:'eu-central-1',bucket:'archive',prefix:'',accessKey:'AK2',pathStyle:false,rootFolders:0,ok:false,error:'403 Forbidden'},
 ];
 const roots=[
  {id:1,path:'/data/manga',relativePath:'data/manga',usedBytes:0,name:'Manga',languages:['en'],languageFolders:false,storageId:9,accessible:true,freeSpace:200*GB,seriesCount:12,objectStorage:false,createdAt:'2026-01-01T00:00:00Z'},
  {id:2,path:'/.storage/1/webtoons',relativePath:'webtoons',usedBytes:96*GB,name:'Webtoons',languages:['ko'],languageFolders:false,storageId:1,accessible:true,freeSpace:0,seriesCount:3,objectStorage:true,createdAt:'2026-01-01T00:00:00Z'},
 ];
 const posted:Record<string,any[]>={};
 await page.route('**/api/v1/**',async route=>{
  const req=route.request();
  const p=new URL(req.url()).pathname;
  if(req.method()!=='GET')(posted[p]??=[]).push(req.postDataJSON());
  if(p.endsWith('/auth/status'))return route.fulfill({json:{authenticated:true,authDisabled:true,account:{kind:'anonymous',id:0,permissions:['admin']}}});
  if(p.endsWith('/rootfolders')&&req.method()==='GET')return route.fulfill({json:roots});
  if(p.endsWith('/rootfolders'))return route.fulfill({json:{id:3,...req.postDataJSON(),createdAt:'2026-01-01T00:00:00Z'}});
  if(p.endsWith('/storages/test'))return route.fulfill({json:{ok:true}});
  if(p.endsWith('/storages/settings'))return route.fulfill({json:{locked:false,file:'/config/storage.json'}});
  if(p.endsWith('/storages')&&req.method()==='POST'){
   const s={id:3,kind:'s3',...req.postDataJSON(),primary:false,locked:false,rootFolders:0,ok:true};
   delete s.secretKey;
   storages.push(s);
   return route.fulfill({json:s});
  }
  if(p.endsWith('/storages'))return route.fulfill({json:storages});
  if(p.endsWith('/library-access'))return route.fulfill({json:{libraries:[],entries:[]}});
  return route.fulfill({status:503,json:{detail:'Not part of this fixture'}});
 });
 await page.goto('/settings/media');
 const folders=page.locator('table').nth(1); // the storages table comes first
 await expect(folders.getByText("This server's disk").filter({visible:true})).toBeVisible();
 await expect(folders.getByText('Home bucket',{exact:true}).filter({visible:true})).toBeVisible();
 await expect(folders.getByText(/ used$/).filter({visible:true})).toBeVisible();
 await expect(folders.getByText('webtoons/',{exact:true}).filter({visible:true})).toBeVisible();
 await expect(page.getByText('Not working').filter({visible:true})).toBeVisible();
 await expect(page.getByText('archive · AWS eu-central-1').filter({visible:true})).toBeVisible();
 await expect(page.getByText('Primary',{exact:true}).filter({visible:true})).toBeVisible();

 // a library on the primary storage shows it picked
 await folders.getByRole('button',{name:'Edit'}).filter({visible:true}).first().click();
 const edit=page.getByRole('dialog',{name:'Edit library'});
 await expect(edit.getByRole('radio',{name:/This server's disk/})).toBeChecked();
 await expect(edit.getByText(/Move the titles there/)).toHaveCount(0);
 await edit.getByRole('button',{name:'Cancel'}).click();
 await expect(edit).toHaveCount(0);

 await page.getByRole('button',{name:'Add library'}).click();
 const editor=page.getByRole('dialog',{name:'Add library'});
 await editor.getByLabel('Name').fill('Novels');
 await editor.getByLabel('Path').fill('library/new');
 await editor.getByRole('button',{name:'Add a storage…'}).click();
 const dialog=page.getByRole('dialog',{name:'Add a storage'});
 await dialog.getByRole('button',{name:'S3-compatible bucket'}).click();
 await dialog.getByLabel('Name',{exact:true}).fill('New bucket');
 await dialog.getByLabel('Bucket').fill('fresh');
 await dialog.getByLabel('Access key').fill('KEY');
 await dialog.getByLabel('Secret key',{exact:true}).fill('SECRET');
 await dialog.getByRole('button',{name:'Test',exact:true}).click();
 await expect(dialog.getByText('Connected: listed, wrote and removed a test file.')).toBeVisible();
 await dialog.getByRole('button',{name:'Save'}).click();
 await expect(dialog).toHaveCount(0);
 expect(posted['/api/v1/storages'][0]).toMatchObject({name:'New bucket',kind:'s3',bucket:'fresh',accessKey:'KEY',secretKey:'SECRET',pathStyle:true});
 await expect(editor.getByRole('radio',{name:/New bucket/})).toBeChecked();
 await editor.getByRole('checkbox',{name:/Any language/}).uncheck();
 await editor.getByRole('combobox',{name:'Add language'}).selectOption({label:'English'});
 await editor.getByRole('button',{name:'Save'}).click();
 await expect(editor).toHaveCount(0);
 expect(posted['/api/v1/rootfolders'][0]).toEqual({path:'library/new',name:'Novels',languages:['en'],languageFolders:true,storageId:3});
});
