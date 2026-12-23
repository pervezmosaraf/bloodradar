const {chromium}=require('playwright-core')
const assert=require('node:assert/strict')
const site='https://bloodradar-tau.vercel.app'
;(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true})
 try{
 for(const width of [360,768,1440]){
 const p=await browser.newPage({viewport:{width,height:900}})
 let errors=0
 p.on('pageerror',()=>errors++)
 for(const route of ['/','/register','/register-donor','/login','/admin/login','/find-donors','/emergency-request','/about','/contact','/dashboard/admin','/dashboard/requester','/dashboard/donor']){
 const res=await p.goto(site+route,{waitUntil:'domcontentloaded',timeout:45000})
 assert.equal(res.status(),200,route)
 assert.equal(res.headers()['x-frame-options'],'DENY')
 if(route.startsWith('/dashboard/')) assert.equal(new URL(p.url()).pathname,route.endsWith('admin')?'/admin/login':'/login')
 await p.locator('body').waitFor()
 await p.evaluate(()=>document.fonts.ready)
 if(await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1)){console.log('overflow',width,route);process.exitCode=1}
 if(errors){console.log('page error',width,route);process.exitCode=1;errors=0}
 }
 console.log('checked',width)
 await p.close()
 }
 }finally{await browser.close()}
})().catch(e=>{console.log(e.name,e.code);process.exitCode=1})
