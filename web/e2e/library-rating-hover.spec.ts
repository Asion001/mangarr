import { test, expect, type Page } from '@playwright/test';

const title={id:1,title:'Moonlight',sortTitle:'moonlight',status:'ongoing',monitored:true,monitorNew:'all',rootFolderId:1,path:'Moonlight',profileId:1,language:'en',sourcePriorityMode:'inherit',readingDirection:'rtl',tags:[],
  metadata:{links:{AniList:'https://anilist.co/manga/1'},ratings:{mangadex:{score:8.2,max:10,votes:1200},anilist:{score:86,max:100,votes:38000}}},score:8.4,
  addOptions:{pending:false},addedAt:'2026-09-17T00:00:00Z',updatedAt:'2026-09-17T00:00:00Z',coverUrl:'',following:false,
  stats:{chapterCount:10,monitoredCount:10,fileCount:10,missingCount:0,cleanedCount:0,sizeOnDisk:1234,spaceSaved:0,lastChapter:10,readCount:0,inProgressCount:0}};

async function library(page:Page){
  await page.route('https://anilist.co/**',route=>route.fulfill({contentType:'text/html',body:'site'}));
  await page.route('**/api/v1/**',async route=>{
    const p=new URL(route.request().url()).pathname;
    if(p.endsWith('/auth/status')) return route.fulfill({json:{authenticated:true,authDisabled:true,account:{kind:'anonymous',id:0,permissions:[]}}});
    if(p.endsWith('/reading/shelf')) return route.fulfill({json:{items:[]}});
    if(p.endsWith('/series/search')) return route.fulfill({json:{page:1,pageSize:36,total:1,totalSize:1234,languages:['en'],genres:[],genreCounts:{},items:[title]}});
    return route.fulfill({json:[]});
  });
}

test('hovering a cover score shows each provider, and its rows open the site, not the title',async({page,context})=>{
  await library(page);
  await page.goto('/');
  const ratings=page.getByRole('group',{name:'Ratings'});
  const badge=page.getByText('8.4',{exact:true});
  await badge.hover();
  await expect(ratings).toBeVisible();
  await expect(ratings).toBeInViewport({ratio:1});
  await expect(ratings).toContainText(/AniList.*86%.*38K.*MangaDex.*8\.2.*1\.2K/);
  await page.screenshot({path:test.info().outputPath('posters.png')});
  const here=page.url();
  const opened=context.waitForEvent('page');
  await ratings.getByRole('link',{name:/AniList/}).click();
  expect((await opened).url()).toBe('https://anilist.co/manga/1');
  await ratings.getByText('MangaDex').click();
  expect(page.url()).toBe(here);
  await page.keyboard.press('Escape');
  await expect(ratings).toHaveCount(0);
  await page.mouse.move(0,0);
  await badge.hover();
  await expect(ratings).toBeVisible();
  await page.mouse.move(0,0);
  await expect(ratings).toHaveCount(0);
  // the score is still part of the cover: a click opens the title
  await badge.click();
  await expect(page).toHaveURL(/\/series\/1$/);
});

test('the table shows the same window on its Rating column',async({page})=>{
  await page.addInitScript(()=>localStorage.setItem('mangarr:ui:anonymous:0',JSON.stringify({locale:'en',options:{libraryColumns:['status','rating']}})));await page.addInitScript(()=>localStorage.setItem('seriesView','table'));
  await library(page);
  await page.goto('/');
  await page.getByText('8.4',{exact:true}).hover();
  const ratings=page.getByRole('group',{name:'Ratings'});
  await expect(ratings).toBeVisible();
  await expect(ratings).toBeInViewport({ratio:1});
  await page.screenshot({path:test.info().outputPath('table.png')});
});

test('a finger on a score opens the title, not the window',async({browser})=>{
  const context=await browser.newContext({hasTouch:true,isMobile:true,viewport:{width:390,height:844}});
  const page=await context.newPage();
  await library(page);
  await page.goto('http://127.0.0.1:5173/');
  await page.getByText('8.4',{exact:true}).tap();
  await expect(page).toHaveURL(/\/series\/1$/);
  await expect(page.getByRole('group',{name:'Ratings'})).toHaveCount(0);
  await context.close();
});
