import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import {DatabaseSync} from 'node:sqlite'
import {default as app} from '../worker/index.js'
import {createRequire} from 'node:module'
const require=createRequire(import.meta.url)
const {chromium}=require('playwright')
const sql=new DatabaseSync(':memory:')
for(const f of fs.readdirSync('drizzle').sort())sql.exec(fs.readFileSync('drizzle/'+f,'utf8'))
const DB={prepare:q=>({bind:(...v)=>({all:()=>({results:sql.prepare(q).all(...v)}),first:()=>sql.prepare(q).get(...v),run:()=>({meta:sql.prepare(q).run(...v)})})})}
let who='test-owner'
const server=http.createServer(async(req,res)=>{
 try{
  const headers=new Headers(req.headers)
  headers.delete('oai-authenticated-user-id')
  if(who)headers.set('oai-authenticated-user-id',who)
  const request=new Request('http://'+req.headers.host+req.url,{method:req.method,headers,...(['GET','HEAD'].includes(req.method)?{}:{body:req,duplex:'half'})})
  const r=await app.fetch(request,{DB})
  res.writeHead(r.status,Object.fromEntries(r.headers))
  res.end(Buffer.from(await r.arrayBuffer()))
 }catch(e){res.writeHead(500);res.end('Local test error');console.error(e)}
})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
const origin='http://127.0.0.1:'+server.address().port
let browser
try{
 browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']})
 const ctx=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true})
 await ctx.route('**/*',route=>route.request().url().startsWith(origin+'/')?route.continue():route.abort())
 const page=await ctx.newPage()
 const errors=[];page.on('pageerror',e=>errors.push(e.message))
 await page.goto(origin)
 await page.locator('#lead-email').fill('mobile@example.invalid')
 await page.locator('#consent').check()
 await page.locator('#lead-form button').click()
 await page.getByText('Saved to your private lead inbox.').waitFor()
 await page.goto(origin+'/dashboard.html#leads')
 await page.getByText('mobile@example.invalid',{exact:true}).waitFor()
 await page.reload()
 await page.getByText('mobile@example.invalid',{exact:true}).waitFor()
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
 const stale=await ctx.newPage()
 const profile=stale.waitForResponse(r=>r.url().endsWith('/profile'))
 await stale.goto(origin)
 await profile
 who='other-test-owner'
 await stale.locator('#lead-email').fill('stale@example.invalid')
 await stale.locator('#consent').check()
 await stale.locator('#lead-form button').click()
 await stale.getByText('Account changed. Reload this page before saving.').waitFor()
 assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM preview_leads WHERE owner_id=?').get(who).n,0)
 await page.goto(origin+'/dashboard.html#leads')
 await page.reload()
 await page.waitForFunction(()=>/Cloud ready|Cloud copy loaded/.test(document.querySelector('#storage')?.textContent||''))
 assert.equal(await page.getByText('mobile@example.invalid',{exact:true}).count(),0)
 assert.deepEqual(errors,[])
 who=null
 assert.equal((await ctx.request.get(origin+'/dashboard.html')).status(),401)
 console.log('Mobile browser passed: lead intake, reload persistence, no horizontal overflow, stale account denial, other account isolation, signed-out denial. No external calls.')
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));sql.close()}
