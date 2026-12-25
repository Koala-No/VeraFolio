import {test,expect} from '@playwright/test'
test.beforeEach(async ({page}) => {
  page.on('pageerror',e=>console.log('PAGEERROR',e.message))
  page.on('response',r=>{if(r.status()>=400)console.log('HTTP',r.status(),r.url())})
  page.on('requestfailed',r=>console.log('FAILED',r.url(),r.failure()))
  page.on('console',m=>{if(m.type()==='error')console.log('BROWSER',m.text().slice(0,500))})
  await page.route('**/src/main.tsx*',async route=>{
    const resp=await route.fetch()
    const body=(await resp.text()).replace(/const error = catalog.error \?\? study.error;/,m=>m+' if(error) console.error(error.stack);')
    await route.fulfill({response:resp,body})
  })
})
test('standalone start', async({page})=>{
  await page.goto('/')
  await expect(page.getByRole('button',{name:'设置',exact:true})).toBeVisible({timeout:5500})
})
