"""
Real-browser test of the bundled web client: a citizen goes through phone code -> passkey -> ID photos -> selfie, then
staff approve the case and suspend the user. Uses Chrome's virtual authenticator, so no fingerprint is needed.

  pip install playwright            # uses your installed Chrome, no browser download needed
  npm run dev                       # in another terminal, with SERVE_WEB=true DEV_SEED_ADMINS=true DEV_ENDPOINTS=true
  python scripts/e2e-browser.py     # BASE_URL and CHROME_PATH can be set if yours differ
"""
import asyncio, os, random
from playwright.async_api import async_playwright

BASE = os.environ.get('BASE_URL', 'http://localhost:8080')
CHROME = os.environ.get('CHROME_PATH')  # None = Playwright's own Chromium (run: playwright install chromium)
AUTH = {'protocol': 'ctap2', 'transport': 'internal', 'hasResidentKey': True, 'hasUserVerification': True, 'isUserVerified': True, 'automaticPresenceSimulation': True}


async def citizen(browser, scenario):
    ctx = await browser.new_context(viewport={'width': 430, 'height': 860})
    page = await ctx.new_page()
    cdp = await ctx.new_cdp_session(page)
    await cdp.send('WebAuthn.enable')
    await cdp.send('WebAuthn.addVirtualAuthenticator', {'options': AUTH})
    phone = '868 555 %04d' % random.randint(1000, 9999)
    await page.goto(BASE + '/')
    await page.click('#consent'); await page.click('#go')
    await page.click('#ph'); await page.keyboard.type(phone, delay=15); await page.click('#send')
    await page.wait_for_selector('.sms'); await page.click('.sms')       # tap the dev inbox banner to fill the code
    await page.wait_for_selector('#pk'); await page.click('#pk')         # create the passkey
    await page.wait_for_selector('[data-d]')
    await page.click('#dv'); await page.select_option('#sc', scenario); await page.click('#dv')
    await page.click('#st')
    for _ in range(3):                                                    # front, back, selfie
        await page.wait_for_selector('#sample'); await page.click('#sample')
        await page.wait_for_selector('.cap img'); await page.click('#use')
    await page.wait_for_selector('.big', timeout=60000)
    return phone, await page.inner_text('h1')


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=CHROME, args=['--no-sandbox'])
        phone, title = await citizen(b, 'pass');            assert title == 'You’re verified', title;               print('pass          ->', title)
        _, title = await citizen(b, 'face_reject');         assert title == 'We couldn’t verify you', title;        print('face_reject   ->', title)
        phone, title = await citizen(b, 'face_mismatch');   assert title == 'A person is checking', title;          print('face_mismatch ->', title)

        staff = await (await b.new_context(viewport={'width': 1280, 'height': 860})).new_page()
        await staff.goto(BASE + '/admin')
        await staff.click('[data-e="reviewer@pruuf.test"]'); await staff.click('#f button.btn')
        await staff.click('[data-t=queue]'); await staff.wait_for_selector('tr.row'); await staff.click('tr.row >> nth=0')
        await staff.wait_for_selector('#ev img')
        await staff.select_option('#dec', 'approve'); await staff.fill('#nt', 'Checked the photos by hand. Same person, approving.')
        await staff.click('#rs button.btn'); await staff.wait_for_selector('#m .note')
        print('reviewer      ->', await staff.inner_text('#m'))
        await staff.click('#so')
        await staff.click('[data-e="admin@pruuf.test"]'); await staff.click('#f button.btn')
        await staff.click('[data-t=users]'); await staff.fill('#ph', phone); await staff.click('#lk button'); await staff.wait_for_selector('#act')
        await staff.fill('#rn', 'Holding while we investigate a report'); await staff.click('[data-a=suspend]')
        await staff.wait_for_selector('#m .note'); print('admin         ->', await staff.inner_text('#m'))
        await staff.click('[data-t=audit]'); await staff.wait_for_selector('.tag.g, .tag.t')
        chain = await staff.locator('.tag.g, .tag.t').first.inner_text(); assert 'intact' in chain, chain; print('audit         ->', chain)

        # Coralwind (fictional bank) hand-off: needs DEMO_BANK=true
        ctx = await b.new_context(viewport={'width': 430, 'height': 860}); bank = await ctx.new_page()
        cdp = await ctx.new_cdp_session(bank); await cdp.send('WebAuthn.enable'); await cdp.send('WebAuthn.addVirtualAuthenticator', {'options': AUTH})
        r = await bank.goto(BASE + '/bank')
        if r and r.ok:
            await bank.goto(BASE + '/bank/apply'); await bank.click('#ok'); await bank.click('#go')
            await bank.wait_for_selector('#consent'); await bank.click('#consent'); await bank.click('#go')
            await bank.click('#ph'); await bank.keyboard.type('868 555 %04d' % random.randint(1000, 9999), delay=15); await bank.click('#send')
            await bank.wait_for_selector('.sms'); await bank.click('.sms'); await bank.wait_for_selector('#pk'); await bank.click('#pk')
            await bank.wait_for_selector('[data-d]'); await bank.click('#st')
            for _ in range(3):
                await bank.wait_for_selector('#sample'); await bank.click('#sample'); await bank.wait_for_selector('.cap img'); await bank.click('#use')
            await bank.wait_for_selector('#partner', timeout=60000); await bank.click('#partner')
            await bank.wait_for_selector('.badge.good', timeout=15000); print('coralwind     ->', await bank.inner_text('h1'))
        else:
            print('coralwind     -> skipped (set DEMO_BANK=true)')
        await b.close()
    print('\nALL BROWSER CHECKS PASSED')

asyncio.run(main())
