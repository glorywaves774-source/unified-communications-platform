"""Browser E2E for the v18 workspace: sign-up lands in the app (preview mode), side-menu navigation,
two-way SMS keywords, USSD builder + simulator with a payment, invoices and the public pay page,
payment links with QR codes, sign-out/sign-in, mobile menu, and axe on every workspace section.

Start the dev server in preview mode:
  REQUIRE_EMAIL_VERIFICATION=false PROVIDER_WEBHOOK_SECRET=<24+ chars> API_RATE_LIMIT_PER_MINUTE=5000 npm run dev
psql is used only to approve the test sender ID (done by the platform review workflow in real use).
"""
import os, re, secrets, subprocess, sys
from playwright.sync_api import sync_playwright, expect

WEB = os.environ.get("WEB_URL", "http://localhost:5173")
DB = os.environ.get("DATABASE_URL", "postgresql://ucp_api:ucp_api_dev_password@localhost:5432/ucp_dev")
AXE = os.path.join(os.path.dirname(__file__), "..", "..", "node_modules", "axe-core", "axe.min.js")
SHOTS = os.path.join(os.path.dirname(__file__), "screenshots")
EMAIL = f"ws-{secrets.token_hex(3)}@example.test"; PW = "workspace-browser-pw-1"
SENDER = "WS" + secrets.token_hex(2).upper(); CODE = str(secrets.randbelow(80000) + 10000); USSD = f"*{secrets.randbelow(800)+100}*{secrets.randbelow(900)+10}#"
results = []
def check(name, ok): results.append((name, bool(ok))); print(("PASS " if ok else "FAIL ") + name, flush=True)
def psql(sql): return subprocess.run(["psql", DB, "-Atc", f"SELECT set_config('app.is_platform_owner','true',true); {sql}"], capture_output=True, text=True, check=True).stdout.strip()
def axe(page, label):
    # Judge the settled page: wait for entrance animations (not the endless ambient ones) to finish.
    page.evaluate("() => Promise.all(document.getAnimations().filter(a => a.effect && a.effect.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => null)))")
    page.add_script_tag(path=AXE)
    v = page.evaluate("async () => (await axe.run(document, {runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}})).violations.map(x => x.id + ' x' + x.nodes.length + ' ' + x.nodes.slice(0,3).map(n => n.target.join(' ')).join(' | '))")
    if v: print(f"axe ({label}):", v)
    return v
def nav(page, label):
    page.get_by_role("navigation").get_by_role("link", name=label, exact=True).click()

with sync_playwright() as p:
    exe = os.environ.get("CHROME_PATH")
    b = p.chromium.launch(executable_path=exe) if exe else p.chromium.launch()
    pg = b.new_context(viewport={"width": 1440, "height": 1000}).new_page()
    pg.goto(WEB, wait_until="networkidle"); pg.get_by_role("button", name="Create account").click()
    pg.get_by_label("Full name").fill("Ama Mensah"); pg.get_by_label("Organisation name").fill("Akwaaba Shop")
    pg.get_by_label("Email address").fill(EMAIL); pg.get_by_label("Password").fill(PW)
    pg.get_by_role("button", name="Create organisation account").click()
    expect(pg.get_by_role("heading", name="Dashboard", exact=True)).to_be_visible(timeout=10000)
    check("sign-up lands on the dashboard (no email step in preview mode)", True)
    check("preview-mode banner explains email and test providers", pg.get_by_text("Preview mode.").count() == 1)
    check("side menu lists the main areas", all(pg.get_by_role("navigation").get_by_role("link", name=n, exact=True).count() == 1 for n in ["Dashboard", "Bulk SMS", "Inbox & keywords", "USSD apps", "Payments", "Settings & security"]))
    check("dashboard: 0 axe violations", not axe(pg, "dashboard"))

    # Sender ID + a group, from the Bulk SMS area
    nav(pg, "Bulk SMS"); expect(pg.get_by_role("heading", name="Bulk SMS", exact=True)).to_be_visible()
    check("menu navigation updates the address (#/messaging)", pg.url.endswith("#/messaging"))
    pg.get_by_label("Sender name").fill(SENDER); pg.get_by_role("button", name="Create sender request").click()
    expect(pg.get_by_text("Sender ID created as draft")).to_be_visible(timeout=10000)
    psql(f"UPDATE sender_ids SET status='approved', approved_at=now() WHERE sender='{SENDER}'")
    pg.reload(wait_until="networkidle")
    studio = pg.locator("#studio"); studio.get_by_role("tab", name="Import & groups").click()
    studio.get_by_label("New group").fill("Promo list"); studio.get_by_role("button", name="Create group").click()
    expect(studio.get_by_text("Group created.")).to_be_visible(timeout=10000)
    check("bulk SMS: 0 axe violations", not axe(pg, "messaging"))

    # Two-way SMS
    nav(pg, "Inbox & keywords"); expect(pg.get_by_role("heading", name="Two-way SMS", exact=True)).to_be_visible()
    pg.get_by_label("Short code or number").fill(CODE); pg.get_by_role("button", name="Add", exact=True).click()
    expect(pg.get_by_text(re.compile("only after the network"))).to_be_visible(timeout=10000)
    pg.get_by_label("Keyword", exact=True).fill("join"); pg.get_by_label("When someone texts it").select_option("join_group")
    pg.get_by_label("Reply", exact=False).first.fill("Welcome! You're on the Akwaaba list. Reply STOP to leave.")
    pg.get_by_role("button", name="Add keyword").click(); expect(pg.get_by_text("Keyword is live.")).to_be_visible(timeout=10000)
    check("keyword shows as JOIN", pg.get_by_text(f"JOIN → {CODE}").count() == 1)
    pg.get_by_label("Message", exact=True).fill("Join"); pg.get_by_role("button", name="Send test text").click()
    expect(pg.get_by_text(re.compile(r"Test message handled: Joined group, reply queued"))).to_be_visible(timeout=10000)
    check("test text joined the group and queued the reply", True)
    check("inbox shows the text as unread", pg.get_by_text("INBOX · 1 UNREAD").count() == 1)
    pg.get_by_label("Message", exact=True).fill("stop"); pg.get_by_role("button", name="Send test text").click()
    expect(pg.get_by_text(re.compile(r"Opted out \(STOP\)")).first).to_be_visible(timeout=10000); check("STOP handled automatically", True)
    check("inbox & keywords: 0 axe violations", not axe(pg, "inbox"))

    # USSD
    nav(pg, "USSD apps")
    pg.get_by_label("New app name").fill("Shop menu"); pg.get_by_label("USSD code").fill(USSD); pg.get_by_role("button", name="Create app").click()
    expect(pg.get_by_text(re.compile("App created from the starter menu"))).to_be_visible(timeout=10000)
    pg.get_by_label("Text shown").first.fill("Akwaaba! What would you like?"); pg.get_by_role("button", name="Save", exact=True).click()
    expect(pg.get_by_text("Saved.")).to_be_visible(timeout=10000)
    pg.get_by_role("button", name=f"Dial {USSD}").click(); sim = pg.locator(".phone-sim pre")
    expect(sim).to_contain_text("Akwaaba! What would you like?", timeout=10000); expect(sim).to_contain_text("1. Make a payment")
    check("simulator shows the edited first screen", True)
    for v in ["1", "25"]:
        pg.get_by_label("Your reply").fill(v); pg.get_by_role("button", name="Send", exact=True).click(); pg.wait_for_timeout(400)
    expect(sim).to_contain_text("Pay GHS 25.00 to Akwaaba Shop?")
    pg.get_by_label("Your reply").fill("1"); pg.get_by_role("button", name="Send", exact=True).click()
    expect(sim).to_contain_text("approve GHS 25.00", timeout=10000); check("USSD menu takes a GHS 25 payment", True)
    pg.screenshot(path=os.path.join(SHOTS, "ussd-builder.png"))
    pg.get_by_role("button", name="Publish").click(); expect(pg.get_by_text(re.compile("Live on this platform"))).to_be_visible(timeout=10000)
    check("USSD app published", pg.get_by_text("ACTIVE", exact=True).count() >= 1)
    check("USSD: 0 axe violations", not axe(pg, "ussd"))

    # Payments: approve the USSD payment, then an invoice paid on the public page
    nav(pg, "Payments"); pay = pg.locator("section[aria-labelledby=pay-title]")
    expect(pay.get_by_text(re.compile("Test mode: no real money"))).to_be_visible(timeout=10000); check("payments shows test-mode warning", True)
    pay.get_by_role("tab", name="Payments").click()
    pay.get_by_role("button", name="Test: approve").first.click(); expect(pay.get_by_text("Test payment marked successful.")).to_be_visible(timeout=10000)
    pay.get_by_role("tab", name="Invoices").click()
    pay.get_by_label("Customer name").fill("Kofi Boateng"); pay.get_by_label("Customer phone (to text the invoice)").fill("0201234567")
    pay.get_by_label("What it's for").fill("School fees term 1"); pay.get_by_label("Amount (GHS)").fill("300")
    pay.get_by_label("Let the customer pay in instalments").check(); pay.get_by_label("Smallest instalment (GHS)").fill("100")
    pay.get_by_role("button", name="Create invoice").click(); expect(pay.get_by_text(re.compile(r"Invoice INV-\d+ created"))).to_be_visible(timeout=10000)
    pay.get_by_role("button", name="Text it").click(); expect(pay.get_by_text(re.compile("Invoice texted to"))).to_be_visible(timeout=10000)
    pay.get_by_role("button", name="QR code").first.click(); expect(pay.get_by_role("img", name=re.compile("QR code for INV-"))).to_be_visible()
    check("invoice created, texted, QR code shown", True)
    pay_url = psql(f"SELECT 'x' || public_code FROM invoices WHERE customer_name='Kofi Boateng' AND tenant_id=(SELECT tenant_id FROM sender_ids WHERE sender='{SENDER}')").splitlines()[-1][1:]
    cust = b.new_context(viewport={"width": 420, "height": 860}).new_page()
    cust.goto(f"{WEB}/pay/{pay_url}", wait_until="networkidle")
    expect(cust.get_by_role("heading", name=re.compile("Invoice INV-"))).to_be_visible(timeout=10000)
    check("pay page shows organisation and amount due", cust.get_by_text("Akwaaba Shop").count() >= 1 and cust.get_by_text("Due GHS 300.00").count() == 1)
    check("pay page: 0 axe violations", not axe(cust, "pay page"))
    cust.get_by_label("Mobile money number").fill("020 123 4567"); cust.get_by_label("Amount (GHS)").fill("100")
    cust.get_by_role("button", name=re.compile("Pay .*with mobile money")).click()
    expect(cust.get_by_text(re.compile("Telecel Cash"))).to_be_visible(timeout=10000); check("customer asked to approve on Telecel Cash", True)
    pay.get_by_role("tab", name="Payments").click(); pg.reload(wait_until="networkidle"); pay = pg.locator("section[aria-labelledby=pay-title]")
    pay.get_by_role("tab", name="Payments").click(); pay.get_by_role("button", name="Test: approve").first.click()
    expect(cust.get_by_text("Payment received ✓")).to_be_visible(timeout=15000); check("pay page updates itself to 'Payment received'", True)
    cust.screenshot(path=os.path.join(SHOTS, "pay-page.png"))
    expect(cust.get_by_text("Due GHS 200.00")).to_be_visible(timeout=5000); check("invoice shows GHS 200 still due", True)

    pay.get_by_role("tab", name="Payment links").click()
    pay.get_by_label("Title").fill("Sunday offering"); pay.get_by_role("button", name="Create link").click()
    expect(pay.get_by_text(re.compile("Payment link created"))).to_be_visible(timeout=10000)
    pay.get_by_role("tab", name="Overview").click()
    expect(pay.get_by_text("GHS 125.00").first).to_be_visible(timeout=10000); check("overview: GHS 125 collected (25 USSD + 100 invoice)", True)
    pg.screenshot(path=os.path.join(SHOTS, "payments-overview.png"))
    check("payments: 0 axe violations", not axe(pg, "payments"))

    # Dashboard reflects activity; settings; sign out and back in
    nav(pg, "Dashboard"); expect(pg.get_by_text("GHS 125.00")).to_be_visible(timeout=10000)
    expect(pg.get_by_text(re.compile(r"[4-7] of 7 done"))).to_be_visible(timeout=10000); check("dashboard checklist progresses", True)
    pg.screenshot(path=os.path.join(SHOTS, "dashboard.png"))
    for label in ["Voice & IVR", "Contact centre", "Wallet & billing", "Reseller", "Settings & security"]:
        nav(pg, label); pg.wait_for_timeout(700)
        check(f"{label}: 0 axe violations", not axe(pg, label))
    pg.get_by_role("button", name="Sign out").click()
    expect(pg.get_by_role("button", name="Sign in securely")).to_be_visible(timeout=10000); check("sign out returns to the website", True)
    pg.get_by_label("Email address").fill(EMAIL); pg.get_by_label("Password").fill(PW); pg.get_by_role("button", name="Sign in securely").click()
    expect(pg.get_by_role("heading", name="Dashboard", exact=True)).to_be_visible(timeout=10000); check("sign in goes straight to the dashboard", True)
    pg.reload(wait_until="networkidle"); expect(pg.get_by_role("heading", name="Dashboard", exact=True)).to_be_visible(timeout=10000)
    check("refreshing keeps you signed in", True)

    m = b.new_context(viewport={"width": 390, "height": 844}).new_page()
    m.goto(WEB, wait_until="networkidle"); m.get_by_label("Email address").fill(EMAIL); m.get_by_label("Password").fill(PW); m.get_by_role("button", name="Sign in securely").click()
    expect(m.get_by_role("button", name="Open menu")).to_be_visible(timeout=10000); m.get_by_role("button", name="Open menu").click()
    m.get_by_role("navigation").get_by_role("link", name="Payments", exact=True).click()
    expect(m.get_by_role("heading", name="Payments", exact=True)).to_be_visible(timeout=10000); check("mobile: menu button opens navigation", True)
    check("mobile: 0 axe violations", not axe(m, "mobile"))
    # Motion: on by default, fully off for people who ask their device to reduce motion.
    mv = b.new_context(viewport={"width": 1440, "height": 900}).new_page(); mv.goto(WEB, wait_until="networkidle"); mv.wait_for_timeout(300)
    check("home page animates (orbit, floating nodes, entrance)", mv.evaluate("document.getAnimations().length") >= 8)
    mv.evaluate("document.querySelector('#architecture').scrollIntoView({block:'center'})"); mv.wait_for_timeout(1500)
    check("platform services diagram animates (a request flows down the stack)", mv.evaluate("document.querySelector('#architecture').getAnimations({subtree:true}).filter(a => a.playState === 'running' && a.effect.getComputedTiming().iterations === Infinity).length") >= 8)
    rm = b.new_context(viewport={"width": 1440, "height": 900}, reduced_motion="reduce").new_page(); rm.goto(WEB, wait_until="networkidle"); rm.wait_for_timeout(300)
    check("reduce motion: nothing keeps moving", rm.evaluate("document.getAnimations().filter(a => a.playState === 'running').length") == 0)
    check("reduce motion: every section is visible", rm.evaluate("[...document.querySelectorAll('.reveal')].every(e => getComputedStyle(e).opacity === '1')"))
    b.close()

failed = [n for n, ok in results if not ok]
print(f"{len(results)-len(failed)}/{len(results)} workspace browser checks passed")
sys.exit(1 if failed else 0)
