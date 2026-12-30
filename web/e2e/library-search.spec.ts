import { test, expect, type Page } from '@playwright/test';

test('the table sorts by a header and picks columns',async({page})=>{
  const seen:string[]=[];
  await page.route('**/api/v1/**',async route=>{
    const url=new URL(route.request().url());
    const p=url.pathname;
    if(p.endsWith('/auth/status')) return route.fulfill({json:{authenticated:true,authDisabled:true,account:{kind:'anonymous',id:0,permissions:[]}}});
    if(p.endsWith('/rootfolders')) return route.fulfill({json:[{id:1,name:'en',path:'/manga/en',languages:['en'],languageFolders:false}]});
    if(p.endsWith('/reading/shelf')) return route.fulfill({json:{items:[]}});
    if(p.endsWith('/series/search')) {
      seen.push(url.search);
      return route.fulfill({json:{page:1,pageSize:36,total:1,totalSize:1234,languages:['en'],genres:[],genreCounts:{},items:[{
        id:1,title:'Moonlight',sortTitle:'moonlight',status:'ongoing',monitored:false,monitorNew:'all',rootFolderId:1,path:'Moonlight',profileId:1,language:'en',sourcePriorityMode:'inherit',readingDirection:'rtl',tags:[],metadata:{year:2019,genres:['Romance']},addOptions:{pending:false},addedAt:'2026-09-17T00:00:00Z',updatedAt:'2026-09-17T00:00:00Z',coverUrl:'',following:false,sourceCount:3,
        stats:{chapterCount:10,monitoredCount:10,fileCount:8,missingCount:2,cleanedCount:0,sizeOnDisk:1234,spaceSaved:0,lastChapter:10,readCount:2,inProgressCount:1}
      }]}});
    }
    return route.fulfill({json:[]});
  });
  await page.addInitScript(()=>{ if(!sessionStorage.getItem('seeded')){ sessionStorage.setItem('seeded','1'); localStorage.setItem('seriesView','table'); } });
  await page.goto('/');

  const table=page.getByRole('table');
  await expect(table.getByRole('link',{name:'Moonlight'})).toBeVisible();
  await expect(table.getByRole('columnheader',{name:'Status'})).toBeVisible();
  await table.getByRole('columnheader',{name:'Size'}).getByRole('button').click();
  await expect.poll(()=>seen.some(value=>value.includes('sort=size')&&value.includes('order=desc'))).toBe(true);
  await table.getByRole('columnheader',{name:'Size'}).getByRole('button').click();
  await expect.poll(()=>seen.some(value=>value.includes('sort=size')&&value.includes('order=asc'))).toBe(true);

  await page.getByRole('button',{name:'Table settings'}).click();
  await page.getByRole('checkbox',{name:'Year'}).check();
  await page.getByRole('checkbox',{name:'Sources'}).check();
  await page.getByRole('checkbox',{name:'Added'}).click();
  await expect(table.getByRole('columnheader',{name:'Added'})).toHaveCount(0);
  await expect(table.getByRole('cell',{name:'2019'})).toBeVisible();
  await expect(table.getByRole('cell',{name:'3',exact:true})).toBeVisible();
  await page.reload();
  await expect(page.getByRole('table').getByRole('columnheader',{name:'Year'})).toBeVisible();
  await expect(page.getByRole('table').getByRole('columnheader',{name:'Added'})).toHaveCount(0);
});

const scored=(id:number,title:string,score:number)=>({
  id,title,sortTitle:title,status:'ongoing',monitored:true,monitorNew:'all',rootFolderId:1,path:title,profileId:1,language:'en',sourcePriorityMode:'inherit',readingDirection:'rtl',tags:[],metadata:{ratings:{anilist:{score:score*10,max:100,votes:900}}},addOptions:{pending:false},addedAt:'2026-09-17T00:00:00Z',updatedAt:'2026-09-17T00:00:00Z',coverUrl:'',following:false,score,
  stats:{chapterCount:10,monitoredCount:10,fileCount:8,missingCount:2,cleanedCount:0,sizeOnDisk:1234,spaceSaved:0,lastChapter:10,readCount:2,inProgressCount:1}
});

async function mockScores(page:Page,seen:string[]){
  await page.addInitScript(()=>localStorage.setItem('mangarr:ui:anonymous:0',JSON.stringify({locale:'en',mode:'editing',options:JSON.parse(localStorage.getItem('mangarr:ui:anonymous:0')??'{}').options??{}})));
  await page.route('**/api/v1/**',async route=>{
    const url=new URL(route.request().url());
    const p=url.pathname;
    if(p.endsWith('/auth/status')) return route.fulfill({json:{authenticated:true,authDisabled:true,account:{kind:'anonymous',id:0,permissions:['library.manage','library.edit','library.add']}}});
    if(p.endsWith('/reading/shelf')) return route.fulfill({json:{items:[]}});
    if(p.endsWith('/series/search')) {
      seen.push(url.search);
      const min=Number(url.searchParams.get('minVotes')||0);
      const items=min>500?[scored(1,'Moonlight',9)]:[scored(1,'Moonlight',9),scored(2,'Sunlight',8)];
      return route.fulfill({json:{page:1,pageSize:36,total:items.length,totalSize:1234,languages:['en'],genres:['Romance'],genreCounts:{Romance:1},items,scoreFrom:url.searchParams.get('scoreFrom')||'average',scoreProviders:['anilist','kitsu'],hiddenByVotes:2-items.length}});
    }
    return route.fulfill({json:[]});
  });
}

test('sorts by one provider and hides titles with few votes, and remembers both',async({page})=>{
  const seen:string[]=[];
  await mockScores(page,seen);
  await page.goto('/');
  await page.getByRole('button',{name:'Sort: Title, Ascending'}).click();
  const menu=page.getByRole('dialog',{name:'Sort and rating'});
  await menu.getByRole('button',{name:'Rating',exact:true}).click();
  const from=menu.getByRole('group',{name:'Rating from'});
  await expect(from.getByRole('button',{name:'Average'})).toHaveAttribute('aria-pressed','true');
  await from.getByRole('button',{name:'AniList'}).click();
  await expect(menu.getByText('Titles without a score on AniList come last.')).toBeVisible();
  await menu.getByRole('group',{name:'Minimum votes'}).getByRole('button',{name:'1,000'}).click();
  await expect.poll(()=>seen.some(value=>value.includes('sort=rating')&&value.includes('scoreFrom=anilist')&&value.includes('minVotes=1000'))).toBe(true);
  await expect(menu.getByText('Hidden for too few votes: 1')).toBeVisible();
  await page.keyboard.press('Escape');

  await page.goto('/');
  await expect(page.getByRole('button',{name:'Sort: Rating: AniList, Descending'})).toBeVisible();
  await expect(page.getByText(/^1 (title|matching series)/).last()).toBeVisible();
  await page.getByRole('button',{name:'Remove the minimum votes'}).click();
  await expect(page.getByText(/^2 (titles|series)/).last()).toBeVisible();
});

test('the filter column stays open on the next visit',async({page})=>{
  await mockScores(page,[]);
  await page.goto('/');
  await expect(page.getByRole('complementary',{name:'Filters'})).toHaveCount(0);
  await page.getByRole('button',{name:'Filters'}).click();
  await page.goto('/');
  await expect(page.getByRole('complementary',{name:'Filters'})).toBeVisible();
});
