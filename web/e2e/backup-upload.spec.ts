import { test, expect } from '@playwright/test';

// #87: a backup upload shows how much has gone out, and the bar goes once
// the file is in.
test('uploading a backup shows its progress',async({page})=>{
 let release:()=>void=()=>{};
 const held=new Promise<void>(r=>{release=r;});
 let uploaded=false;
 await page.route('**/api/v1/**',async route=>{
  const p=new URL(route.request().url()).pathname;
  if(p.endsWith('/auth/status'))return route.fulfill({json:{authenticated:true,authDisabled:true,account:{kind:'anonymous',id:0,permissions:['admin']}}});
  if(p.endsWith('/system/backups/upload')){
   await held;
   uploaded=true;
   return route.fulfill({json:{name:'mangarr_uploaded.zip',type:'uploaded',size:2048,created:new Date().toISOString()}});
  }
  if(p.endsWith('/system/backups'))return route.fulfill({json:uploaded?[{name:'mangarr_uploaded.zip',type:'uploaded',size:2048,created:new Date().toISOString()}]:[]});
  return route.fulfill({json:[]});
 });
 await page.goto('/system/backups');
 await page.locator('input[type=file]').setInputFiles({name:'b.zip',mimeType:'application/zip',buffer:Buffer.alloc(2048)});
 await expect(page.getByText(/Uploading the backup…|Checking the backup…/)).toBeVisible();
 await expect(page.getByText(/\/ 2 KB/)).toBeVisible();
 release();
 await expect(page.getByText('Backup added')).toBeVisible();
 await expect(page.getByText(/Uploading the backup…|Checking the backup…/)).toHaveCount(0);
 await expect(page.getByText('mangarr_uploaded.zip')).toBeVisible();
});

test('deleting a backup asks first',async({page})=>{
 const deleted:string[]=[];
 await page.route('**/api/v1/**',route=>{
  const p=new URL(route.request().url()).pathname;
  if(p.endsWith('/auth/status'))return route.fulfill({json:{authenticated:true,authDisabled:true,account:{kind:'anonymous',id:0,permissions:['admin']}}});
  if(route.request().method()==='DELETE'){deleted.push(p);return route.fulfill({status:204});}
  if(p.endsWith('/system/backups'))return route.fulfill({json:deleted.length?[]:[{name:'mangarr_1.zip',type:'manual',size:2048,created:new Date().toISOString()}]});
  return route.fulfill({json:[]});
 });
 await page.goto('/system/backups');
 await expect(page.getByRole('link',{name:'Download'})).toHaveAttribute('href',/system\/backups\/mangarr_1\.zip$/);
 await page.getByRole('button',{name:'More actions'}).click();
 await page.getByRole('menuitem',{name:'Delete'}).click();
 const dialog=page.getByRole('dialog');
 await expect(dialog.getByText(/mangarr_1\.zip is removed from disk/)).toBeVisible();
 await dialog.getByRole('button',{name:'Cancel'}).click();
 expect(deleted).toEqual([]);
 await page.getByRole('button',{name:'More actions'}).click();
 await page.getByRole('menuitem',{name:'Delete'}).click();
 await dialog.getByRole('button',{name:'Delete'}).click();
 await expect(page.getByText('No backups yet')).toBeVisible();
 expect(deleted).toHaveLength(1);
});

test('restoring a backup asks first, and a refused one changes nothing',async({page})=>{
 const restored:string[]=[];
 let bad=true;
 await page.route('**/api/v1/**',route=>{
  const p=new URL(route.request().url()).pathname;
  if(p.endsWith('/auth/status'))return route.fulfill({json:{authenticated:true,authDisabled:true,account:{kind:'anonymous',id:0,permissions:['admin']}}});
  if(p.endsWith('/restore')){
   restored.push(`${route.request().method()} ${p}`);
   if(bad)return route.fulfill({status:422,contentType:'application/problem+json',json:{status:422,detail:'the archive is damaged'}});
   return route.fulfill({json:{}});
  }
  if(p.endsWith('/system/backups'))return route.fulfill({json:[{name:'mangarr_1.zip',type:'manual',size:2048,created:new Date().toISOString()}]});
  return route.fulfill({json:[]});
 });
 await page.goto('/system/backups');
 const ask={click:async()=>{await page.getByRole('button',{name:'More actions'}).click();await page.getByRole('menuitem',{name:'Restore'}).click();}};
 const dialog=page.getByRole('dialog');
 await ask.click();
 await expect(dialog.getByText(/replaced with the data of mangarr_1\.zip/)).toBeVisible();
 await dialog.getByRole('button',{name:'Cancel'}).click();
 await expect(dialog).toHaveCount(0);
 expect(restored).toEqual([]);

 await ask.click();
 await dialog.getByRole('button',{name:'Replace data and restart'}).click();
 await expect(page.getByText('the archive is damaged')).toBeVisible();
 await expect(page).toHaveURL(/\/system\/backups$/);

 bad=false;
 await ask.click();
 await dialog.getByRole('button',{name:'Replace data and restart'}).click();
 await expect(page).toHaveURL(/\/system\/database$/);
 expect(restored).toHaveLength(2);
 expect(restored[1]).toMatch(/^POST .*\/system\/backups\/mangarr_1\.zip\/restore$/);
});
