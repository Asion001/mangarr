import { test, expect } from '@playwright/test';

const roots=[
 {id:1,path:'/data/manga',relativePath:'data/manga',usedBytes:0,storageId:9,name:'Manga',languages:[],languageFolders:true,restricted:false,accessible:true,freeSpace:0,seriesCount:12,objectStorage:false,createdAt:'2026-01-01T00:00:00Z'},
 {id:2,path:'/data/webtoons',relativePath:'data/webtoons',usedBytes:0,storageId:9,name:'Webtoons',languages:['en','ko'],languageFolders:false,restricted:true,accessible:true,freeSpace:0,seriesCount:3,objectStorage:false,createdAt:'2026-01-01T00:00:00Z'},
];
const overview={
 libraries:[
  {id:1,name:'Manga',path:'/data/manga',restricted:false,languages:[{language:'en',titles:9},{language:'ru',titles:3}]},
  {id:2,name:'Webtoons',path:'/data/webtoons',restricted:true,languages:[{language:'en',titles:2},{language:'ko',titles:1}]},
 ],
 entries:[{rootFolderId:2,userId:7,languages:[]}],
};
const groups=[
 {id:1,name:'Admins',builtin:'admins',permissions:['admin'],includeTags:[],excludeTags:[],blockedGenres:[],autoApproveRequests:false,members:1,createdAt:'2026-01-01T00:00:00Z'},
 {id:2,name:'Readers',builtin:'users',permissions:['apps'],includeTags:[],excludeTags:[],blockedGenres:[],autoApproveRequests:false,members:5,createdAt:'2026-01-01T00:00:00Z'},
 {id:3,name:'Kids',builtin:'',permissions:[],includeTags:[],excludeTags:[],blockedGenres:[],autoApproveRequests:false,members:2,createdAt:'2026-01-01T00:00:00Z'},
];
const users=[{id:7,username:'alex',displayName:'Alex',groupId:2,groupName:'Readers',disabled:false,countForCleanup:false,createdAt:'2026-01-01T00:00:00Z'}];

async function fixture(page:import('@playwright/test').Page){
 const sent:{method:string;path:string;query:string;body:any}[]=[];
 await page.route('**/api/v1/**',async route=>{
  const req=route.request();
  const u=new URL(req.url());
  const p=u.pathname;
  if(req.method()!=='GET')sent.push({method:req.method(),path:p,query:u.search,body:req.postDataJSON()});
  if(p.endsWith('/auth/status'))return route.fulfill({json:{authenticated:true,authDisabled:true,account:{kind:'anonymous',id:0,permissions:['admin']}}});
  if(p.endsWith('/rootfolders'))return route.fulfill({json:roots});
  if(p.endsWith('/library-access'))return route.fulfill({json:overview});
  if(p.endsWith('/library-access/entry'))return route.fulfill({status:204});
  if(p.endsWith('/library'))return route.fulfill({json:roots[1]});
  if(p.endsWith('/access'))return route.fulfill({json:req.postDataJSON()});
  if(p.endsWith('/groups'))return route.fulfill({json:groups});
  if(p.endsWith('/users'))return route.fulfill({json:users});
  if(p.endsWith('/storages'))return route.fulfill({json:[{id:9,name:"This server's disk",kind:'local',root:'/',primary:true,locked:false,endpoint:'',publicEndpoint:'',region:'',bucket:'',prefix:'',accessKey:'',pathStyle:false,rootFolders:2,ok:true}]});
  if(p.endsWith('/tags'))return route.fulfill({json:[]});
  if(p.endsWith('/permissions'))return route.fulfill({json:[{key:'apps',label:'Reading apps',description:''}]});
  return route.fulfill({status:503,json:{detail:'Not part of this fixture'}});
 });
 return sent;
}

test('the library list shows names, languages and who sees each',async({page})=>{
 await fixture(page);
 await page.goto('/settings/media');
 const manga=page.locator('tr',{hasText:'data/manga'}).filter({visible:true});
 await expect(manga.getByText('Any language')).toBeVisible();
 await expect(manga.getByText('en 9 · ru 3')).toBeVisible();
 await expect(manga.getByText('{language}/')).toBeVisible();
 await expect(manga.getByText('Everyone')).toBeVisible();
 const webtoons=page.locator('tr',{hasText:'data/webtoons'}).filter({visible:true});
 await expect(webtoons.getByText('English, Korean')).toBeVisible();
 await expect(webtoons.getByText('Alex',{exact:true})).toBeVisible();
 await expect(webtoons.getByText('Hidden from everyone else')).toBeVisible();
});

test('a library is limited to some groups and users, each in some of its languages',async({page})=>{
 const sent=await fixture(page);
 await page.goto('/settings/media');
 const row=page.locator('tr',{hasText:'data/webtoons'}).filter({visible:true});
 await row.getByRole('button',{name:'Edit'}).click();
 const dialog=page.getByRole('dialog',{name:'Edit library'});
 await expect(dialog.getByRole('textbox',{name:'Name'})).toHaveValue('Webtoons');
 await expect(dialog.getByRole('checkbox',{name:/Any language/})).not.toBeChecked();
 await expect(dialog.getByText('Korean',{exact:true})).toBeVisible();
 await expect(dialog.getByRole('radio',{name:/Only these groups and users/})).toBeChecked();
 await expect(dialog.getByText('Alex',{exact:true})).toBeVisible();
 await dialog.getByRole('combobox',{name:'Add a group or user'}).fill('ki');
 await dialog.getByRole('option',{name:/Kids/}).click();
 const kids=dialog.locator('li',{hasText:'Kids'});
 await kids.getByRole('button',{name:"All of the library's languages"}).click();
 const menu=page.getByRole('dialog',{name:'Languages for Kids in Webtoons'});
 await menu.getByRole('radio',{name:'Only these'}).check();
 await expect(menu.getByRole('checkbox',{name:/English/})).toBeChecked();
 await expect(kids.getByRole('button',{name:'English only'})).toBeVisible();
 await page.keyboard.press('Escape');
 await dialog.getByRole('button',{name:'Save'}).click();
 await expect.poll(()=>sent.find(s=>s.path==='/api/v1/rootfolders/2/access')?.body).toEqual({restricted:true,entries:[{userId:7,languages:[]},{groupId:3,languages:['en']}]});
 expect(sent.find(s=>s.path==='/api/v1/rootfolders/2/library')?.body).toEqual({name:'Webtoons',languages:['en','ko'],languageFolders:false});
});

test('the group and user editors list each library they see',async({page})=>{
 const sent=await fixture(page);
 await page.goto('/settings/users?tab=groups');
 await expect(page.getByText('Read only')).toBeVisible();
 await page.getByRole('button',{name:'Edit'}).nth(2).click();
 const group=page.getByRole('dialog',{name:'Edit Kids'});
 const webtoons=group.locator('li',{hasText:'webtoons'});
 await expect(webtoons.getByText('Not visible')).toBeVisible();
 await expect(group.locator('li',{hasText:'manga'}).getByRole('checkbox')).toBeDisabled();
 await webtoons.getByRole('checkbox').click();
 await expect.poll(()=>sent.find(s=>s.path==='/api/v1/library-access/entry')?.body).toEqual({rootFolderId:2,groupId:3,languages:[]});
});
