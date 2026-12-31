import { expect, test } from '@playwright/test';

const item=(id:number,seen:boolean,at:string,title='Tin Rivers')=>({kind:'chapter',at,seriesId:1,seriesTitle:title,chapterId:id,number:String(id),coverUrl:'',readable:true,readState:'unread',seen});

test('new updates are marked, counted in the menu and can be marked seen without reading',async({page})=>{
 let seenBodies:unknown[]=[];
 let left=2;
 await page.route('**/api/v1/**',async route=>{
  const url=new URL(route.request().url());
  const p=url.pathname;
  if(p.endsWith('/auth/status'))return route.fulfill({json:{authenticated:true,account:{kind:'user',id:2,username:'reader',permissions:[]}}});
  if(p.endsWith('/updates/unseen'))return route.fulfill({json:{count:left}});
  if(p.endsWith('/updates/seen')){seenBodies.push(route.request().postDataJSON());left=0;return route.fulfill({json:{count:0}});}
  if(p.endsWith('/updates')){
   const items=left?[item(3,false,'2026-10-20T10:00:00Z'),item(2,false,'2026-10-20T09:00:00Z'),item(1,true,'2026-10-19T09:00:00Z')]:[item(3,true,'2026-10-20T10:00:00Z'),item(2,true,'2026-10-20T09:00:00Z'),item(1,true,'2026-10-19T09:00:00Z')];
   return route.fulfill({json:{items,total:3,page:1,pageSize:50,unseen:left,seenThrough:left?'2026-10-19T12:00:00Z':'2026-10-20T10:00:00Z'}});
  }
  return route.fulfill({json:[]});
 });
 await page.goto('/updates');
 await expect(page.getByText('2 new since you last looked.')).toBeVisible();
 await expect(page.getByRole('link',{name:/Updates/}).first()).toContainText('2');
 await expect(page.getByRole('separator')).toContainText('Seen up to here');
 await page.getByRole('button',{name:'Mark Tin Rivers chapter 3 seen'}).click();
 await expect.poll(()=>seenBodies.at(-1)).toMatchObject({items:[{kind:'chapter',id:3}]});
 await expect(page.getByRole('button',{name:/Mark all/})).toHaveCount(0);
 await expect(page.getByRole('button',{name:/^Mark .* seen$/})).toHaveCount(0);
});

test('filters live in the address and "mark these" sends them',async({page})=>{
 const bodies:Record<string,unknown>[]=[];
 const queries:string[]=[];
 await page.route('**/api/v1/**',async route=>{
  const url=new URL(route.request().url());
  const p=url.pathname;
  if(p.endsWith('/auth/status'))return route.fulfill({json:{authenticated:true,account:{kind:'user',id:2,username:'reader',permissions:[]}}});
  if(p.endsWith('/updates/unseen'))return route.fulfill({json:{count:1}});
  if(p.endsWith('/updates/seen')){bodies.push(route.request().postDataJSON());return route.fulfill({json:{count:0}});}
  if(p.endsWith('/updates')){queries.push(url.search);return route.fulfill({json:{items:[item(5,false,'2026-10-20T10:00:00Z')],total:1,page:1,pageSize:50,unseen:1}});}
  return route.fulfill({json:[]});
 });
 await page.goto('/updates?availability=downloaded&followed=1');
 await expect(page.getByText('Some updates are hidden by the filters.')).toBeVisible();
 expect(queries.at(-1)).toContain('availability=downloaded');
 expect(queries.at(-1)).toContain('followed=true');
 await page.getByRole('button',{name:'Mark these 1 seen'}).click();
 await expect.poll(()=>bodies.length).toBe(1);
 expect(bodies[0]).toMatchObject({all:true,availability:'downloaded',followed:true});
 await page.getByRole('button',{name:'Clear filters'}).click();
 await expect(page).not.toHaveURL(/availability/);
});

test('a new title says who asked for it and who added it',async({page})=>{
 await page.route('**/api/v1/**',async route=>{
  const p=new URL(route.request().url()).pathname;
  if(p.endsWith('/auth/status'))return route.fulfill({json:{authenticated:true,account:{kind:'user',id:2,username:'reader',permissions:['admin']}}});
  const title=(id:number,name:string,people:object)=>({kind:'series',at:'2026-10-20T10:00:00Z',seriesId:id,seriesTitle:name,languages:['en'],coverUrl:'',seen:true,...people});
  if(p.endsWith('/updates'))return route.fulfill({json:{items:[
   title(1,'Night Ferry',{requestedBy:[{id:3,name:'Tove'}],addedBy:{kind:'user',name:'Mika'}}),
   title(2,'Paper Lanterns',{addedBy:{kind:'user',name:'Mika'}}),
   title(3,'Old Harbour',{addedBy:{kind:'unknown'}}),
  ],total:3,page:1,pageSize:50,unseen:0}});
  return route.fulfill({json:[]});
 });
 await page.goto('/updates');
 await expect(page.getByText('Requested by Tove, added by Mika').first()).toBeVisible();
 await expect(page.getByText('Added by Mika',{exact:true}).first()).toBeVisible();
 await expect(page.getByText('Not recorded')).toHaveCount(0);
});

test('a long list scrolls in one place, not in the page behind it as well',async({page})=>{
 await page.route('**/api/v1/**',async route=>{
  const p=new URL(route.request().url()).pathname;
  if(p.endsWith('/auth/status'))return route.fulfill({json:{authenticated:true,account:{kind:'user',id:2,username:'reader',permissions:[]}}});
  if(p.endsWith('/updates'))return route.fulfill({json:{items:Array.from({length:50},(_,i)=>({...item(50-i,false,'2026-10-20T10:00:00Z',`Title ${i}`),seriesId:i+1})),total:50,page:1,pageSize:50,unseen:50}});
  return route.fulfill({json:[]});
 });
 await page.goto('/updates');
 await expect(page.getByText('Title 49').first()).toBeAttached();
 expect(await page.locator('main').evaluate(el=>el.scrollHeight>el.clientHeight)).toBe(true);
 // hidden labels for screen readers used to stretch the page itself
 expect(await page.evaluate(()=>document.documentElement.scrollHeight-window.innerHeight)).toBeLessThanOrEqual(0);
});

test('a day puts the chapters of one title together, and can list them one by one',async({page},info)=>{
 const seen:{items:{id:number}[]}[]=[];
 await page.route('**/api/v1/**',async route=>{
  const p=new URL(route.request().url()).pathname;
  if(p.endsWith('/auth/status'))return route.fulfill({json:{authenticated:true,authDisabled:true,account:{kind:'anonymous',id:0,permissions:[]}}});
  if(p.endsWith('/updates/seen')){seen.push(route.request().postDataJSON());return route.fulfill({json:{count:0}});}
  if(p.endsWith('/updates'))return route.fulfill({json:{items:[
   item(16,false,'2026-10-20T10:00:00Z'),
   {...item(40,true,'2026-10-20T09:30:00Z','Night Ferry'),seriesId:2},
   ...[15,14,13,12,11].map(n=>item(n,n<13,'2026-10-20T09:00:00Z')),
  ],total:7,page:1,pageSize:50,unseen:4}});
  return route.fulfill({json:[]});
 });
 await page.goto('/updates');
 const title=page.getByRole('region',{name:'Tin Rivers'});
 await expect(title).toContainText('6 chapters · Chapters 11 to 16');
 await expect(title.getByRole('link',{name:'Read'})).toHaveCount(3);
 await expect(page.getByRole('region',{name:'Night Ferry'})).toHaveCount(0);
 await page.screenshot({path:info.outputPath('updates-titles.png')});
 // pressing a row reads the chapter, as its button does
 await title.getByText('Chapter 15',{exact:true}).click();
 await expect(page).toHaveURL(/\/read\/15$/);
 await page.goBack();
 await title.getByRole('button',{name:'Show 3 more'}).click();
 await expect(title.getByRole('link',{name:'Read'})).toHaveCount(6);
 await title.getByRole('button',{name:'Chapters of Tin Rivers'}).click();
 await expect(title.getByRole('link',{name:'Read'})).toHaveCount(0);
 await title.getByRole('button',{name:'Mark Tin Rivers seen'}).click();
 await expect.poll(()=>seen.at(-1)?.items.map(i=>i.id)).toEqual([16,15,14,13]);
 // the grouping can be turned off, and stays off
 await page.getByRole('button',{name:'Group by'}).click();
 await page.getByRole('button',{name:'No grouping'}).click();
 await expect(page.getByRole('link',{name:'Read'})).toHaveCount(7);
 await page.reload();
 await expect(page.getByRole('link',{name:'Read'})).toHaveCount(7);
 await page.evaluate(()=>localStorage.removeItem('mangarr:ui:anonymous:0'));
 await page.setViewportSize({width:390,height:844});
 await page.reload();
 await expect(title.getByRole('link',{name:'Read'})).toHaveCount(3);
 await page.screenshot({path:info.outputPath('updates-titles-phone.png')});
});
