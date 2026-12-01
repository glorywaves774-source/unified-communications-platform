"""Browser E2E for virtual numbers (v19): the Platform Owner adds numbers to the pool, a customer
finds and rents one, sets opening hours and call handling, tests calls, sees the wallet check on a
priced number and releases a number; axe on both screens and on mobile.

Start the dev server in preview mode with an owner email:
  REQUIRE_EMAIL_VERIFICATION=false PLATFORM_OWNER_EMAIL=<new address> API_RATE_LIMIT_PER_MINUTE=5000 npm run dev
then OWNER_EMAIL=<same address> python tests/browser/numbers_flow.py
"""
import os, re, secrets, sys
from playwright.sync_api import sync_playwright, expect

WEB = os.environ.get("WEB_URL", "http://localhost:5173")
AXE = os.path.join(os.path.dirname(__file__), "..", "..", "node_modules", "axe-core", "axe.min.js")
SHOTS = os.path.join(os.path.dirname(__file__), "screenshots")
OWNER = os.environ["OWNER_EMAIL"]; PW = "numbers-browser-pw-1"
free = "030" + str(secrets.randbelow(9000000) + 1000000); paid = "030" + str(secrets.randbelow(9000000) + 1000000)
pretty = lambda d: f"{d[:3]} {d[3:6]} {d[6:]}"
results = []
def check(name, ok): results.append((name, bool(ok))); print(("PASS " if ok else "FAIL ") + name, flush=True)
def axe(page, label):
    # Judge the settled page: wait for entrance animations (not the endless ambient ones) to finish.
    page.evaluate("() => Promise.all(document.getAnimations().filter(a => a.effect && a.effect.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => null)))")
    page.add_script_tag(path=AXE)
    v = page.evaluate("async () => (await axe.run(document, {runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}})).violations.map(x => x.id + ' x' + x.nodes.length + ' ' + x.nodes.slice(0,3).map(n => n.target.join(' ')).join(' | '))")
    if v: print(f"axe ({label}):", v)
    return v
def register(page, email, name, org):
    page.goto(WEB, wait_until="networkidle"); page.get_by_role("button", name="Create account").click()
    page.get_by_label("Full name").fill(name); page.get_by_label("Organisation name").fill(org)
    page.get_by_label("Email address").fill(email); page.get_by_label("Password").fill(PW)
    page.get_by_role("button", name="Create organisation account").click()
    expect(page.get_by_role("heading", name="Dashboard", exact=True)).to_be_visible(timeout=10000)
nav = lambda page, label: page.get_by_role("navigation").get_by_role("link", name=label, exact=True).click()

with sync_playwright() as p:
    exe = os.environ.get("CHROME_PATH")
    b = p.chromium.launch(executable_path=exe) if exe else p.chromium.launch()
    own = b.new_context(viewport={"width": 1440, "height": 1000}).new_page()
    register(own, OWNER, "Platform Owner", "Platform HQ")
    nav(own, "Number pool"); expect(own.get_by_role("heading", name="Number pool", exact=True)).to_be_visible()
    own.get_by_label("Numbers (one per line, e.g. 0302123456)").fill(f"{free}\nnot-a-number")
    own.get_by_label("Texts").check(); own.get_by_label("Where they come from (carrier / allocation ref.)").fill("Browser test allocation")
    own.get_by_role("button", name="Add to pool").click()
    expect(own.get_by_text(re.compile(r"Added 1\. 0 already in the pool\. Not valid: not-a-number"))).to_be_visible(timeout=10000)
    own.get_by_label("Numbers (one per line, e.g. 0302123456)").fill(paid); own.get_by_label("Texts").uncheck()
    own.get_by_label("Monthly price (GHS)").fill("50"); own.get_by_label("Setup price (GHS)").fill("20"); own.get_by_role("button", name="Add to pool").click()
    expect(own.get_by_text(re.compile(r"^Added 1\."))).to_be_visible(timeout=10000)
    check("owner adds numbers to the pool, invalid ones reported", True)
    check("number pool: 0 axe violations", not axe(own, "pool"))

    pg = b.new_context(viewport={"width": 1440, "height": 1000}).new_page()
    register(pg, f"clinic-{secrets.token_hex(3)}@example.test", "Esi Owusu", "Akwaaba Clinic")
    menu = pg.get_by_role("navigation"); check("customer menu has Virtual numbers but not Number pool", menu.get_by_role("link", name="Virtual numbers").count() == 1 and menu.get_by_role("link", name="Number pool").count() == 0)
    nav(pg, "Virtual numbers"); panel = pg.locator("section[aria-labelledby=numbers-title]")
    expect(panel.get_by_text("You have no numbers yet.")).to_be_visible(timeout=10000)
    panel.get_by_role("tab", name="Get a number").click()
    panel.get_by_label("Contains digits").fill(free[-7:]); panel.get_by_role("button", name="Search").click()
    row = panel.locator(".payment-row", has_text=pretty(free)); expect(row).to_be_visible(timeout=10000)
    row.get_by_role("button", name="Choose").click()
    expect(panel.get_by_text("GHS 0.00").first).to_be_visible()
    panel.get_by_label("Name (optional)").fill("Reception"); panel.get_by_label("What will you use it for?").fill("Clinic reception line")
    check("cannot get a number without the declaration", panel.get_by_role("button", name="Get this number").is_disabled())
    panel.get_by_label(re.compile("used by my organisation, lawfully")).check(); panel.get_by_role("button", name="Get this number").click()
    expect(panel.get_by_text(re.compile(rf"{re.escape(pretty(free))} is yours"))).to_be_visible(timeout=10000)
    check("customer rents a number", True)

    panel.get_by_role("button", name="Settings").click()
    panel.get_by_label("Open 24 hours, every day").check()
    panel.get_by_label("When open, calls…").select_option("forward"); panel.get_by_label("Phone to ring").fill("024 499 9888")
    panel.get_by_label("Message callers hear (voicemail / announcement)").fill("Akwaaba Clinic is closed. Please leave a message.")
    panel.get_by_role("button", name="Save call settings").click(); expect(panel.get_by_text("Call settings saved.")).to_be_visible(timeout=10000)
    panel.get_by_role("button", name="Test call").click()
    expect(panel.get_by_text("Open: the call would ring +233244999888.")).to_be_visible(timeout=10000); check("test call: open → rings the clinic phone", True)
    panel.get_by_label("Open 24 hours, every day").uncheck()
    for d in ["Tue", "Wed", "Thu", "Fri"]: panel.get_by_label(d, exact=True).uncheck()
    panel.get_by_role("button", name="Save call settings").click(); expect(panel.get_by_text("Call settings saved.")).to_be_visible(timeout=10000)
    panel.get_by_label("Tonight at 9pm").check(); panel.get_by_role("button", name="Test call").click()
    expect(panel.get_by_text(re.compile(r"Closed: the call would say “Akwaaba Clinic is closed\. Please leave a message\.” and record a voicemail"))).to_be_visible(timeout=10000)
    check("test call: after hours → voicemail with the clinic's message", True)
    expect(panel.locator(".payment-row", has_text="+233244123456").first).to_be_visible(); check("test calls appear in recent calls", True)
    pg.screenshot(path=os.path.join(SHOTS, "virtual-number-settings.png"), full_page=True)
    check("virtual numbers: 0 axe violations", not axe(pg, "numbers"))

    panel.get_by_role("tab", name="Get a number").click()
    panel.get_by_label("Contains digits").fill(paid[-7:]); panel.get_by_role("button", name="Search").click()
    panel.locator(".payment-row", has_text=pretty(paid)).get_by_role("button", name="Choose").click()
    expect(panel.get_by_text("GHS 70.00")).to_be_visible(); panel.get_by_label("What will you use it for?").fill("Second line")
    panel.get_by_label(re.compile("used by my organisation, lawfully")).check(); panel.get_by_role("button", name="Get this number").click()
    expect(panel.get_by_text(re.compile(r"costs GHS 70\.00 now .* Your wallet has GHS 0\.00"))).to_be_visible(timeout=10000)
    check("priced number refused with a clear wallet message", True)

    panel.get_by_role("tab", name=re.compile("My numbers")).click(); panel.get_by_role("button", name="Settings").click()
    e164 = "+233" + free[1:]
    check("release button stays disabled until the number is typed", panel.get_by_role("button", name="Release number").is_disabled())
    panel.get_by_label(f"Type {e164} to release it").fill(e164); panel.get_by_role("button", name="Release number").click()
    expect(panel.get_by_text(re.compile(r"released\. It stays reserved for 30 days"))).to_be_visible(timeout=10000); check("customer releases the number", True)
    own.reload(wait_until="networkidle"); own.get_by_label("Show").select_option("quarantine")
    expect(own.locator(".payment-row", has_text=pretty(free))).to_contain_text("resting until", timeout=10000); check("owner sees the released number resting", True)

    m = b.new_context(viewport={"width": 390, "height": 844}).new_page()
    m.goto(f"{WEB}/#/numbers", wait_until="networkidle"); m.get_by_label("Email address").fill(OWNER); m.get_by_label("Password").fill(PW); m.get_by_role("button", name="Sign in securely").click()
    expect(m.get_by_role("heading", name="Virtual numbers", exact=True)).to_be_visible(timeout=10000)
    check("signing in from a link opens that screen", True)
    check("mobile: 0 axe violations", not axe(m, "mobile numbers"))
    b.close()

failed = [n for n, ok in results if not ok]
print(f"{len(results)-len(failed)}/{len(results)} virtual-number browser checks passed")
sys.exit(1 if failed else 0)
