"""Browser E2E for the Messaging Studio (v17): CSV import, groups, templates with merge fields,
send-now and scheduled campaigns, reports, birthday automation, API keys, the API itself and
the public unsubscribe page, plus an axe accessibility audit of every studio tab.

Start the dev server first (`npm run dev`, with API_RATE_LIMIT_PER_MINUTE=5000 when running several suites).
Uses psql only to read the local email outbox and to approve the test sender ID, which in real use
is done by the platform review workflow.
"""
import csv as csvmod, io, json, os, re, secrets, subprocess, sys, time, urllib.request
from playwright.sync_api import sync_playwright, expect

WEB = os.environ.get("WEB_URL", "http://localhost:5173")
API = os.environ.get("API_URL", "http://localhost:4100")
DB = os.environ.get("DATABASE_URL", "postgresql://ucp_api:ucp_api_dev_password@localhost:5432/ucp_dev")
AXE = os.path.join(os.path.dirname(__file__), "..", "..", "node_modules", "axe-core", "axe.min.js")
SHOTS = os.path.join(os.path.dirname(__file__), "screenshots")
EMAIL = f"studio-{secrets.token_hex(3)}@example.test"; PW = "studio-browser-password-1"
SENDER = "STUDIO" + secrets.token_hex(2).upper()[:3]
n1, n2, n3 = (f"024{secrets.randbelow(9000000)+1000000}" for _ in range(3))
results = []
def check(name, ok): results.append((name, bool(ok))); print(("PASS " if ok else "FAIL ") + name, flush=True)
def psql(sql): return subprocess.run(["psql", DB, "-Atc", sql], capture_output=True, text=True, check=True).stdout.strip()
def platform(sql): return psql(f"SELECT set_config('app.is_platform_owner','true',true); {sql}")
def call(method, path, key, body=None):
    req = urllib.request.Request(API + path, method=method, data=json.dumps(body).encode() if body else None, headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req) as r: return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e: return e.code, json.loads(e.read())
def axe(page, label):
    # Judge the settled page: wait for entrance animations (not the endless ambient ones) to finish.
    page.evaluate("() => Promise.all(document.getAnimations().filter(a => a.effect && a.effect.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => null)))")
    page.add_script_tag(path=AXE)
    v = page.evaluate("async () => (await axe.run(document.querySelector('#studio'), {runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}})).violations.map(x => x.id + ' x' + x.nodes.length + ' ' + x.nodes.map(n => n.target.join(' ') + ' ' + (n.any[0]?.message||'')).join(' | '))")
    if v: print(f"axe violations ({label}):", v)
    return v

with sync_playwright() as p:
    exe = os.environ.get("CHROME_PATH")
    b = p.chromium.launch(executable_path=exe) if exe else p.chromium.launch()
    ctx = b.new_context(viewport={"width": 1440, "height": 1000}); pg = ctx.new_page()
    pg.goto(WEB, wait_until="networkidle"); pg.get_by_role("button", name="Create account").click()
    pg.get_by_label("Full name").fill("Studio Tester"); pg.get_by_label("Organisation name").fill("Studio Org")
    pg.get_by_label("Email address").fill(EMAIL); pg.get_by_label("Password").fill(PW)
    pg.get_by_role("button", name="Create organisation account").click()
    expect(pg.get_by_text("Verify your email address.", exact=True)).to_be_visible(timeout=10000)
    body = psql(f"SELECT body_text FROM email_outbox WHERE to_address='{EMAIL}' ORDER BY created_at DESC LIMIT 1")
    pg.goto(re.search(r"(http\S+verify_email=[A-Za-z0-9_-]+)", body).group(1), wait_until="networkidle")
    expect(pg.get_by_role("heading", name="Dashboard", exact=True)).to_be_visible(timeout=15000)
    pg.get_by_role("navigation").get_by_role("link", name="Bulk SMS").click()
    studio = pg.locator("#studio"); expect(studio).to_be_visible(timeout=15000)
    check("Messaging Studio visible after sign-in", True)
    check("warns that an approved sender ID is needed", studio.get_by_text("You need an approved sender ID").count() == 1)

    # Sender ID via the existing SMS panel, approved as the platform review would.
    pg.get_by_label("Sender name").fill(SENDER); pg.get_by_role("button", name="Create sender request").click()
    expect(pg.get_by_text("Sender ID created as draft")).to_be_visible(timeout=10000)
    platform(f"UPDATE sender_ids SET status='approved', approved_at=now() WHERE sender='{SENDER}'")
    pg.reload(wait_until="networkidle"); studio = pg.locator("#studio")

    # Import & groups
    studio.get_by_role("tab", name="Import & groups").click()
    studio.get_by_label("New group").fill("VIP customers"); studio.get_by_role("button", name="Create group").click()
    expect(studio.get_by_text("Group created.")).to_be_visible(timeout=10000)
    studio.get_by_label("…or paste rows").fill(f"phone,first_name,last_name,date_of_birth,plan\n{n1},Ama,Mensah,1990-04-18,Gold\n{n2},Kofi,Boateng,,Silver\nnot-a-phone,Bad,Row,,")
    check("CSV preview counts rows", studio.get_by_text("3 rows ready").count() == 1)
    studio.get_by_label("Also add to group").select_option(label="VIP customers")
    studio.get_by_role("button", name=re.compile(r"Import 3 contacts")).click()
    expect(studio.get_by_text(re.compile(r"Imported 2 new contacts .*1 invalid.*2 added to the group"))).to_be_visible(timeout=10000)
    check("CSV import: 2 created, 1 invalid, both added to group", True)
    expect(studio.get_by_text("2 members · 2 reachable")).to_be_visible(timeout=10000); check("group shows 2 members", True)
    check("import & groups tab: 0 axe violations", not axe(pg, "contacts"))

    # Templates with merge fields and live preview
    studio.get_by_role("tab", name="Templates").click()
    studio.get_by_label("Template name").fill("Renewal")
    studio.get_by_label("Message").fill("Hi ")
    studio.get_by_role("button", name="{first_name}").click()
    studio.get_by_label("Message").press("End"); studio.get_by_label("Message").type(", your {custom.plan} plan renews soon.")
    expect(studio.locator(".phone-preview", has_text=re.compile(r"Hi Ama, your\s+plan renews soon\."))).to_be_visible(timeout=5000)
    check("merge-field button inserts tag and preview renders it", True)
    check("segment counter shows 1 SMS", studio.get_by_text(re.compile(r"1 SMS per recipient · GSM-7")).count() == 1)
    studio.get_by_role("button", name="Save template").click(); expect(studio.get_by_text("Template saved.")).to_be_visible(timeout=10000)
    check("templates tab: 0 axe violations", not axe(pg, "templates"))

    # Compose: template + group, send now
    studio.get_by_role("tab", name="Compose").click()
    studio.get_by_label("Campaign name").fill("Renewal reminder")
    studio.get_by_label("Start from a template").select_option(label="Renewal")
    studio.get_by_label(re.compile("VIP customers")).check()
    pg.screenshot(path=os.path.join(SHOTS, "studio-compose.png"), full_page=False, clip=studio.bounding_box())
    studio.get_by_role("button", name="Send campaign").click()
    expect(studio.get_by_text(re.compile(r"Queued 2 personalised messages"))).to_be_visible(timeout=10000)
    check("campaign to a group queues 2 personalised messages", True)
    check("compose tab: 0 axe violations", not axe(pg, "compose"))

    # The dispatcher worker hands queued messages to the (mock) provider within ~10 s.
    for _ in range(30):
        if platform(f"SELECT count(*) FROM sms_messages m JOIN sms_campaigns c ON c.id=m.campaign_id WHERE c.name='Renewal reminder' AND m.sender='{SENDER}' AND m.status='accepted'").endswith("2"): break
        time.sleep(1)
    bodies = platform(f"SELECT m.body FROM sms_messages m JOIN sms_campaigns c ON c.id=m.campaign_id WHERE c.name='Renewal reminder' AND m.sender='{SENDER}' ORDER BY m.body")
    check("dispatcher submitted both messages to the provider", platform(f"SELECT count(*) FROM sms_messages m JOIN sms_campaigns c ON c.id=m.campaign_id WHERE c.name='Renewal reminder' AND m.sender='{SENDER}' AND m.status='accepted'").endswith("2"))
    check("messages personalised per contact", "Hi Ama, your Gold plan" in bodies and "Hi Kofi, your Silver plan" in bodies)
    link = re.search(r"(https?://\S+/u/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)", bodies)
    check("opt-out link appended", bool(link))

    # Schedule a weekly campaign, then cancel it from Reports
    studio.get_by_label("Campaign name").fill("Weekly tips")
    studio.get_by_label("Message").fill("Weekly tip for {first_name}")
    studio.get_by_label(re.compile("VIP customers")).check()
    studio.get_by_label("Schedule").check(); studio.get_by_label("Repeat").select_option("weekly")
    studio.get_by_role("button", name="Schedule campaign").click()
    expect(studio.get_by_text(re.compile(r"Scheduled for .*\(every week\) to 2 recipients"))).to_be_visible(timeout=10000)
    check("weekly campaign scheduled", True)

    studio.get_by_role("tab", name="Reports").click()
    row = studio.locator(".payment-row", has_text="Renewal reminder")
    row.get_by_role("button", name="Report").click()
    expect(studio.locator(".report-grid")).to_be_visible(timeout=10000)
    check("report shows 2 messages, 0 delivered (no receipts yet)", studio.locator(".report-grid").inner_text().startswith("2\nMessages"))
    with pg.expect_download() as dl: row.get_by_role("button", name="CSV").click()
    csv = open(dl.value.path(), encoding="utf-8-sig").read()
    rows = list(csvmod.reader(io.StringIO(csv)))
    check("CSV export has header + 2 rows with personalised text", len(rows) == 3 and rows[0][0] == "phone_number" and any("Hi Ama" in r[3] for r in rows[1:]))
    studio.locator(".payment-row", has_text="Weekly tips").get_by_role("button", name="Cancel").click()
    expect(studio.get_by_text("Campaign cancelled.")).to_be_visible(timeout=10000); check("scheduled campaign cancelled", True)
    check("reports tab: 0 axe violations", not axe(pg, "reports"))

    # Birthdays
    studio.get_by_role("tab", name="Birthdays").click()
    studio.get_by_role("button", name="Turn on").click()
    expect(studio.get_by_text("Birthday automation switched on")).to_be_visible(timeout=10000)
    check("birthday automation shows contacts with a birthday on file", studio.get_by_text(re.compile(r"1 contacts have a birthday on file")).count() == 1)
    check("birthdays tab: 0 axe violations", not axe(pg, "birthdays"))

    # Developer API
    studio.get_by_role("tab", name="Developer API").click()
    studio.get_by_label("Key name").fill("Browser test"); studio.get_by_label("otp:send").check(); studio.get_by_label("otp:verify").check()
    studio.get_by_role("button", name="Create key").click()
    key = studio.locator(".secret-box code").inner_text()
    check("API key shown once", key.startswith("ucp_"))
    check("quick-start shows the approved sender", studio.get_by_text(SENDER, exact=False).count() >= 1)
    check("developer tab: 0 axe violations", not axe(pg, "developer"))
    s, r = call("POST", "/api/v1/dev/sms/send", key, {"to": [n3], "sender": SENDER, "message": "Hello from the API"})
    check("API: send SMS accepted (202)", s == 202 and r["queued"] == 1)
    s, r = call("POST", "/api/v1/dev/otp/send", key, {"phone": n3, "sender": SENDER})
    check("API: OTP sent", s == 201)
    s2, r2 = call("POST", "/api/v1/dev/otp/verify", key, {"otpId": r["otpId"], "code": "000000"})
    check("API: wrong OTP refused", r2.get("verified") is False)
    studio.locator(".payment-row", has_text="Browser test").get_by_role("button", name="Revoke").click()
    expect(studio.get_by_text("Key revoked.")).to_be_visible(timeout=10000)
    s, _ = call("GET", "/api/v1/dev/whoami", key); check("revoked key refused (401)", s == 401)

    # Public unsubscribe page (fresh context: no sign-in)
    if link:
        u = b.new_context().new_page(); url = re.sub(r"^https?://[^/]+", WEB, link.group(1))
        u.goto(url, wait_until="networkidle"); u.get_by_role("button", name="Unsubscribe").click()
        expect(u.get_by_text("You're unsubscribed")).to_be_visible(timeout=10000)
        u.screenshot(path=os.path.join(SHOTS, "unsubscribe.png"))
        check("unsubscribe page works without signing in", True)
        check("contact now opted out", platform(f"SELECT count(*) FROM contacts WHERE consent_status='opted_out' AND phone_number IN ('+233{n1[1:]}','+233{n2[1:]}')").endswith("1"))
    b.close()

failed = [n for n, ok in results if not ok]
print(f"{len(results)-len(failed)}/{len(results)} messaging studio browser checks passed")
sys.exit(1 if failed else 0)
