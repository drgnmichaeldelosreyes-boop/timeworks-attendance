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
        browser = p.chromium.launch(**({'executable_path': os.environ['CHROMIUM_EXECUTABLE']} if os.environ.get('CHROMIUM_EXECUTABLE') else {}),headless=True,args=['--no-sandbox','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream'])
        page = browser.new_page(viewport={'width':1440,'height':900},accept_downloads=True)
        errors=[]
        # Synthetic descriptors and Chromium's fake camera are test-only fixtures.
        page.add_init_script("""function fixtureLandmarks(){
          const prompt=document.getElementById('live-challenge')?.textContent||'';
          const h=prompt.includes('Close both eyes')?.8:3.6,yaw=prompt.includes('left side')?.27:prompt.includes('right side')?-.27:0;
          const positions=Array.from({length:68},()=>({x:0,y:0}));
          for(const [i,x] of [[36,92],[42,152]])[
            [x,65],[x+6,65-h],[x+18,65-h],[x+24,65],[x+18,65+h],[x+6,65+h]
          ].forEach(([x,y],j)=>positions[i+j]={x,y});
          positions[30]={x:134+yaw*60,y:90};
          return {positions};
        }
        window.faceapi={
          nets:Object.fromEntries(['tinyFaceDetector','faceLandmark68Net','faceRecognitionNet'].map(k=>[k,{loadFromUri:async()=>{}}])),
          TinyFaceDetectorOptions:function(){},
          detectAllFaces:()=>({withFaceLandmarks:()=>({withFaceDescriptors:async()=>[{detection:{box:{x:80,y:60,width:120,height:120}},descriptor:Array(128).fill(0.01),landmarks:fixtureLandmarks()}]})})
        };""")
        def login_admin():
            page.locator('#admin-access').click()
            page.locator('#auth-email').fill('admin@timeworks.test')
            page.locator('#auth-password').fill('TimeWorksDemo!')
            page.locator('#auth-login-submit').click()
            expect(page.locator('#app')).to_be_visible()
        def login_employee(code='EMP-002'):
            page.locator('#employee-access').click()
            page.locator('#employee-id').fill(code)
            page.locator('#employee-login-submit').click()
            expect(page.locator('#app')).to_be_visible()
        def enroll_face(pending=False):
            page.locator('#face-consent').check()
            page.locator('#camera-toggle').click()
            expect(page.locator('#camera-toggle')).to_have_text('Disable camera')
            page.locator('#enroll').click()
            expect(page.locator('#enroll')).to_be_hidden()
            expect(page.locator('.camera-panel #time-in')).to_be_visible()
            expect(page.locator('.camera-panel #time-out')).to_be_visible()
            expect(page.locator('#face-status')).to_have_text('Awaiting approval' if pending else 'Enrolled on this device')
        page.on('pageerror',lambda e:errors.append(str(e)))
        page.on('dialog',lambda dialog:dialog.accept())
        page.goto('http://127.0.0.1:'+str(server.server_port))
        expect(page.locator('#login')).to_be_visible()
        expect(page.locator('#app')).to_be_hidden()
        login_admin()
        expect(page.locator('#metrics .metric')).to_have_count(4)
        expect(page.locator('#present-panel')).to_be_visible()
        page.screenshot(path='/tmp/timeworks-desktop.png',full_page=True)
        page.locator('[data-view=clock]').click()
        expect(page.locator('#time-in')).to_be_disabled()
        enroll_face()
        expect(page.locator('#time-in')).to_be_enabled()
        page.locator('#time-in').click()
        expect(page.locator('#punch-message')).to_contain_text('Time in recorded')
        expect(page.locator('#time-in')).to_be_disabled()
        expect(page.locator('#time-out')).to_be_enabled()
        page.locator('#time-out').click()
        expect(page.locator('#punch-message')).to_contain_text('Time out recorded')
        page.locator('[data-view=dashboard]').click()
        expect(page.locator('#present-table img').first).to_be_visible()
        page.locator('#present-table [data-photo-kind=out]').first.click()
        expect(page.locator('#snapshot-dialog')).to_be_visible()
        page.locator('#snapshot-close').click()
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
        expect(page.locator('#employees-table')).to_contain_text('08:30–17:30')
        page.locator('[data-view=settings]').click()
        page.locator('#shift-department').select_option('Warehouse')
        page.locator('#shift-preset').select_option('warehouse')
        expect(page.locator('#shift-start')).to_have_value('07:30')
        expect(page.locator('#shift-end')).to_have_value('16:30')
        page.locator('#shift-apply').click()
        expect(page.locator('#toast')).to_contain_text('Schedule updated')
        page.locator('#shift-department').select_option('__new_department__')
        expect(page.locator('#shift-department-name')).to_be_visible()
        page.locator('#shift-department-name').fill('Live Sellers')
        page.locator('#shift-start').fill('10:00')
        page.locator('#shift-end').fill('19:00')
        page.locator('#shift-apply').click()
        expect(page.locator('#shift-department')).to_have_value('Live Sellers')
        page.locator('#shift-department-name').fill('Live Commerce')
        page.locator('#shift-apply').click()
        expect(page.locator('#shift-department')).to_have_value('Live Commerce')

        page.locator('[data-view=employees]').click()
        expect(page.locator('#employees-table')).to_contain_text('07:30–16:30')
        page.locator('[data-view=payroll]').click()
        expect(page.locator('#payroll-table')).to_contain_text('Draft gross pay')
        with page.expect_download() as download:
            page.locator('#export-payroll').click()
        assert download.value.suggested_filename=='timeworks-detailed-payroll.csv'
        with page.expect_download() as summary_download:
            page.locator('#export-payroll-summary').click()
        assert summary_download.value.suggested_filename=='timeworks-draft-payroll.csv'
        page.locator('#signout').click()
        login_employee()
        expect(page.locator('#profile-name')).to_have_text('Mia Cruz')
        expect(page.locator('[data-view=payroll]')).to_be_hidden()
        expect(page.locator('#metrics')).not_to_contain_text('Hourly rate')
        expect(page.locator('#metrics')).not_to_contain_text('Salary')
        expect(page.locator('#payroll-metrics')).to_be_empty()
        expect(page.locator('#payroll-table')).to_be_empty()
        page.locator('[data-view=settings]').click()
        expect(page.locator('#currency-setting')).to_be_hidden()

        expect(page.locator('#present-panel')).to_be_hidden()
        expect(page.locator('#present-table img')).to_have_count(0)
        expect(page.locator('[data-view=employees]')).to_be_hidden()
        page.locator('[data-view=records]').click()
        expect(page.locator('#records-table')).not_to_contain_text('Alex Reyes')
        expect(page.locator('#records-table [data-review]')).to_have_count(0)
        page.locator('[data-view=clock]').click()
        expect(page.locator('#time-in')).to_be_disabled()
        enroll_face(pending=True)
        expect(page.locator('#time-out')).to_be_disabled()
        page.locator('#signout').click()
        login_admin()
        page.locator('[data-view=employees]').click()
        page.locator('[data-approve-face=demo-staff]').click()
        expect(page.locator('#toast')).to_contain_text('Face enrollment approved')
        page.locator('#signout').click()
        login_employee()
        page.locator('[data-view=clock]').click()
        page.locator('#face-consent').check()
        page.locator('#camera-toggle').click()
        page.locator('#time-out').click()
        expect(page.locator('#punch-message')).to_contain_text('Time out recorded')
        page.reload()
        login_admin()
        expect(page.locator('#profile-name')).to_have_text('Alex Reyes')
        page.locator('[data-view=employees]').click()
        expect(page.locator('#employees-table')).to_contain_text('Test Employee')
        # Check the full layout in common desktop, tablet and phone sizes.
        for width,height in [(1440,900),(1024,768),(768,1024),(390,844),(320,568)]:
            page.set_viewport_size({'width':width,'height':height})
            compact=width<=850
            for view in ['dashboard','clock','records','employees','payroll','settings']:
                if compact:
                    page.locator('#menu-toggle').click()
                    expect(page.locator('#menu-toggle')).to_have_attribute('aria-expanded','true')
                    expect(page.locator('#sidebar')).to_be_visible()
                    assert page.locator('#main-content').evaluate('(el)=>el.inert')
                page.locator('[data-view='+view+']').click()
                expect(page.locator('#view-'+view)).to_be_visible()
                if compact:
                    expect(page.locator('#menu-toggle')).to_have_attribute('aria-expanded','false')
                    expect(page.locator('#sidebar')).to_be_hidden()
                    assert not page.locator('#main-content').evaluate('(el)=>el.inert')
                assert page.evaluate('document.documentElement.scrollWidth<=window.innerWidth+1'), f'Horizontal overflow at {width}px in {view}'
                if width<=700 and view in ['records','employees','payroll']:
                    expect(page.locator('#view-'+view+' .table-wrap tbody tr').first).to_have_css('display','grid')
                if view=='clock' and compact:
                    assert page.locator('.camera-panel').bounding_box()['y']<page.locator('.punch-panel').bounding_box()['y']
                if view=='payroll':
                    with page.expect_download() as dtr_download:
                        page.locator('#export-dtr').click()
                    assert dtr_download.value.suggested_filename=='timeworks-dtr.csv'
                if width==390 and view=='dashboard':
                    page.screenshot(path='/tmp/timeworks-mobile.png',full_page=True)
            if compact:
                page.locator('#menu-toggle').click()
                page.keyboard.press('Escape')
                expect(page.locator('#sidebar')).to_be_hidden()
                page.locator('#menu-toggle').click()
                page.locator('#menu-close').click()
                expect(page.locator('#sidebar')).to_be_hidden()
                page.locator('#menu-toggle').click()
                page.locator('#menu-backdrop').click(position={'x':width-6,'y':height-6})
                expect(page.locator('#sidebar')).to_be_hidden()
        # A short landscape viewport must retain access to the drawer's bottom controls.
        page.set_viewport_size({'width':667,'height':375})
        page.locator('#menu-toggle').click()
        page.locator('#signout').scroll_into_view_if_needed()
        expect(page.locator('#signout')).to_be_in_viewport()
        page.set_viewport_size({'width':1200,'height':800})
        expect(page.locator('#sidebar')).to_be_visible()
        assert not page.locator('#main-content').evaluate('(el)=>el.inert')
        assert not errors, errors
        print('PASS: dashboard, attendance workflow, filters, approvals, exports, employee creation, role isolation, persistence, five responsive viewports, mobile menu and DTR download; no browser errors.')
        browser.close()
finally:
    server.shutdown()
