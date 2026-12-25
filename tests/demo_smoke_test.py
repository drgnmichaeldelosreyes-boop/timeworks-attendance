"""Run from repo root: python tests/demo_smoke_test.py (Playwright and Chromium required)."""
import http.server, threading, pathlib, os
from functools import partial
from playwright.sync_api import sync_playwright, expect

root = pathlib.Path(__file__).resolve().parents[1]/'docs'
handler = partial(http.server.SimpleHTTPRequestHandler,directory=str(root))
server = http.server.ThreadingHTTPServer(('127.0.0.1',0),handler)
threading.Thread(target=server.serve_forever,daemon=True).start()
try:
    with sync_playwright() as p:
        browser = p.chromium.launch(**({'executable_path': os.environ['CHROMIUM_EXECUTABLE']} if os.environ.get('CHROMIUM_EXECUTABLE') else {}),headless=True,args=['--no-sandbox'])
        page = browser.new_page(viewport={'width':1440,'height':900},accept_downloads=True)
        errors=[]
        page.on('pageerror',lambda e:errors.append(str(e)))
        page.on('dialog',lambda dialog:dialog.accept())
        page.goto('http://127.0.0.1:'+str(server.server_port))
        expect(page.locator('#app')).to_be_visible()
        expect(page.locator('#metrics .metric')).to_have_count(4)
        page.screenshot(path='/tmp/timeworks-desktop.png',full_page=True)
        page.locator('[data-view=clock]').click()
        expect(page.locator('#time-in')).to_be_enabled()
        page.locator('#time-in').click()
        expect(page.locator('#punch-message')).to_contain_text('Time in recorded')
        expect(page.locator('#time-in')).to_be_disabled()
        expect(page.locator('#time-out')).to_be_enabled()
        page.locator('#time-out').click()
        expect(page.locator('#punch-message')).to_contain_text('Time out recorded')
        page.locator('[data-view=records]').click()
        page.locator('#record-search').fill('Alex Reyes')
        page.locator('#record-status').select_option('pending')
        expect(page.locator('#records-table tbody tr')).to_have_count(1)
        page.locator('#records-table [data-review=approved]').click()
        expect(page.locator('#records-table')).to_contain_text('No records')
        page.locator('#clear-filters').click()
        with page.expect_download() as download:
            page.locator('#export-attendance').click()
        assert download.value.suggested_filename=='timeworks-attendance.csv'
        page.locator('[data-view=employees]').click()
        page.locator('#add-employee').click()
        form=page.locator('#employee-form')
        form.locator('[name=employee_code]').fill('EMP-007')
        form.locator('[name=full_name]').fill('Test Employee')
        form.locator('[name=department]').fill('Operations')
        form.locator('[name=hourly_rate]').fill('90')
        form.locator('button[type=submit]').click()
        expect(page.locator('#employees-table')).to_contain_text('Test Employee')
        page.locator('[data-view=payroll]').click()
        expect(page.locator('#payroll-table')).to_contain_text('Draft gross pay')
        with page.expect_download() as download:
            page.locator('#export-payroll').click()
        assert download.value.suggested_filename=='timeworks-detailed-payroll.csv'
        with page.expect_download() as summary_download:
            page.locator('#export-payroll-summary').click()
        assert summary_download.value.suggested_filename=='timeworks-draft-payroll.csv'
        page.locator('#demo-switch').click()
        expect(page.locator('#profile-name')).to_have_text('Mia Cruz')
        expect(page.locator('[data-view=employees]')).to_be_hidden()
        page.locator('[data-view=records]').click()
        expect(page.locator('#records-table')).not_to_contain_text('Alex Reyes')
        expect(page.locator('#records-table [data-review]')).to_have_count(0)
        page.locator('[data-view=clock]').click()
        expect(page.locator('#time-in')).to_be_disabled()
        page.locator('#time-out').click()
        expect(page.locator('#punch-message')).to_contain_text('Time out recorded')
        page.reload()
        expect(page.locator('#profile-name')).to_have_text('Alex Reyes')
        page.locator('[data-view=employees]').click()
        expect(page.locator('#employees-table')).to_contain_text('Test Employee')
        page.set_viewport_size({'width':390,'height':844})
        page.locator('#menu-toggle').click()
        page.locator('[data-view=dashboard]').click()
        page.screenshot(path='/tmp/timeworks-mobile.png',full_page=True)
        assert page.evaluate('document.documentElement.scrollWidth<=window.innerWidth'), 'Unexpected mobile horizontal scroll'
        assert not errors, errors
        print('PASS: dashboard, attendance workflow, filters, approvals, exports, employee creation, role isolation, persistence, mobile viewport; no browser errors.')
        browser.close()
finally:
    server.shutdown()
