import { test, expect } from '@playwright/test';

test('a reader picks their languages in order, the same everywhere or per library',async({page})=>{
 const mine={perLibrary:false,languages:['en'],libraries:[
  {id:1,name:'Manga',available:[{language:'en',titles:9},{language:'ru',titles:4},{language:'ja',titles:1}],languages:[]},
  {id:2,name:'Webtoons',available:[{language:'ko',titles:3}],languages:[]},
 ]};
 const sent:any[]=[];
 await page.route('**/api/v1/**',async route=>{
  const req=route.request();
  const p=new URL(req.url()).pathname;
  if(p.endsWith('/auth/status'))return route.fulfill({json:{authenticated:true,account:{kind:'user',id:1,username:'reader',permissions:[]}}});
  if(p.endsWith('/me/languages')&&req.method()==='PUT'){sent.push(req.postDataJSON());const body=req.postDataJSON();return route.fulfill({json:{...mine,...body,libraries:mine.libraries.map(l=>({...l,...body.libraries.find((x:any)=>x.id===l.id)}))}});}
  if(p.endsWith('/me/languages'))return route.fulfill({json:mine});
  return route.fulfill({json:[]});
 });
 await page.goto('/account/languages');
 const list=page.getByRole('list',{name:'Languages, most wanted first'});
 await expect(list.getByRole('checkbox',{name:'English'})).toBeChecked();
 await expect(list.getByRole('checkbox',{name:'Korean'})).not.toBeChecked();
 await list.getByRole('checkbox',{name:'Russian'}).check();
 await page.getByRole('button',{name:'Move Russian up'}).click();
 await page.getByRole('button',{name:'Save'}).click();
 await expect.poll(()=>sent[0]).toEqual({perLibrary:false,languages:['ru','en'],libraries:[{id:1,languages:[]},{id:2,languages:[]}]});

 await page.getByRole('radio',{name:/Per library/}).check();
 const webtoons=page.getByRole('list',{name:'Webtoons'});
 await expect(webtoons.getByRole('checkbox')).toHaveCount(1);
 await page.getByRole('list',{name:'Manga'}).getByRole('checkbox',{name:'Japanese'}).check();
 await page.getByRole('button',{name:'Save'}).click();
 await expect.poll(()=>sent[1]).toEqual({perLibrary:true,languages:['ru','en'],libraries:[{id:1,languages:['ja']},{id:2,languages:[]}]});
});
