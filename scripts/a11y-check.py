"""Accessibility scan (axe-core, WCAG 2.1 AA) of every citizen-app and console screen on the GitHub Pages build.

npm run build:pages, serve the repo's docs/ folder (for example: python3 -m http.server 9000 from a folder holding a
symlink pruuf-verify -> docs), then: BASE_URL=http://localhost:9000/pruuf-verify/ python3 scripts/a11y-check.py
Needs: pip install playwright, npm install (for axe-core), and Chrome (set executable_path below if needed).
"""
import asyncio, json, os, sys
from playwright.async_api import async_playwright
U=os.environ.get('BASE_URL','http://localhost:9000/pruuf-verify/')
AXE=open(os.path.join(os.path.dirname(__file__),'..','node_modules','axe-core','axe.min.js')).read()
results={}
async def scan(pg,name):
    await pg.add_script_tag(content=AXE)
    r=await pg.evaluate("async()=>{const r=await axe.run(document,{runOnly:['wcag2a','wcag2aa','wcag21a','wcag21aa','best-practice']});return r.violations.map(v=>({id:v.id,impact:v.impact,help:v.help,n:v.nodes.length,t:v.nodes.slice(0,3).map(x=>x.target.join(' ')+' :: '+(x.failureSummary||'').split('\\n').slice(1,2).join(''))}))}")
    results[name]=r
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox'])
        ctx=await b.new_context(viewport={'width':430,'height':900},reduced_motion='reduce')
        k=await ctx.new_page()
        await k.goto(U); await k.wait_for_selector('#consent'); await scan(k,'welcome')
        await k.click('#fullnotice'); await k.wait_for_timeout(500); await scan(k,'notice'); await k.click('#donenotice')
        await k.click('#rlink'); await k.wait_for_timeout(500); await scan(k,'rules'); await k.click('#donerules')
        await k.click('#consent'); await k.click('#go'); await k.wait_for_selector('#ph'); await scan(k,'phone')
        await k.click('#ph'); await k.keyboard.type('929 555 0177',delay=5); await k.click('#send')
        await k.wait_for_selector('.sms',timeout=15000); await scan(k,'code'); await k.click('.sms')
        await k.wait_for_selector('#pk'); await scan(k,'passkey'); await k.click('#pk')
        await k.wait_for_selector('[data-d]'); await scan(k,'document')
        await k.click('#dv'); await k.select_option('#sc','face_reject'); await k.click('#dv'); await k.click('#st')
        await k.wait_for_selector('#sample'); await scan(k,'capture'); await k.click('#sample'); await k.wait_for_selector('.cap img'); await k.wait_for_timeout(300); await scan(k,'capture-preview')
        await k.click('#use')
        for _ in range(2):
            try: await k.wait_for_selector('#sample',timeout=4000)
            except Exception: break
            await k.click('#sample'); await k.wait_for_selector('.cap img'); await k.click('#use')
        await k.wait_for_selector('.big',timeout=20000); await scan(k,'result-failed')
        await k.click('#appeal'); await k.wait_for_selector('#anote'); await scan(k,'appeal')
        a=await ctx.new_page(); await a.set_viewport_size({'width':1400,'height':900})
        await a.goto(U+'admin/'); await a.wait_for_selector('.demoacc button'); await scan(a,'console-login')
        await a.click('#rs'); await a.wait_for_selector('#cd'); await scan(a,'console-reset'); await a.click('#bk'); await a.wait_for_selector('.demoacc button')
        await a.click('.demoacc button:has-text("admin@")'); await a.click('.login .btn'); await a.wait_for_selector('.kpi'); await a.wait_for_timeout(500); await scan(a,'console-dashboard')
        for t in ['failures','alerts','queue','appeals','assist','users','audit','staff','account']:
            await a.click(f'[data-t="{t}"]'); await a.wait_for_timeout(900); await scan(a,'console-'+t)
        await a.click('#mk'); await a.wait_for_selector('#sk'); await scan(a,'console-mfa-setup')
        await b.close()
asyncio.run(main())
tot=0
for k,v in results.items():
    for x in v:
        tot+=1
        print(f"{k:20} {x['impact']:9} {x['id']:28} n={x['n']}  {x['help'][:70]}")
        for t in x['t'][:2]: print('      ',t[:170])
print('TOTAL', tot); sys.exit(1 if tot else 0)
