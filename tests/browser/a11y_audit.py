"""G14 accessibility audit with axe-core (WCAG 2.0/2.1/2.2 A and AA rules) in Chrome.

Requires `npm run dev` (or the preview server) and DATABASE_URL to read the local email outbox.
  python tests/browser/a11y_audit.py
Fails if any violation of impact 'serious' or 'critical' remains; prints all violations.

Note: when running several browser suites back to back from one machine, start the dev server with
API_RATE_LIMIT_PER_MINUTE=5000, otherwise the platform's own per-IP limit (240/min) correctly starts refusing requests.
"""
import json, os, re, secrets, subprocess, sys
from playwright.sync_api import sync_playwright, expect

WEB = os.environ.get("WEB_URL", "http://localhost:5173")
DB = os.environ.get("DATABASE_URL", "postgresql://ucp_api:ucp_api_dev_password@localhost:5432/ucp_dev")
AXE = os.path.join(os.path.dirname(__file__), "..", "..", "node_modules", "axe-core", "axe.min.js")
TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]
email = f"a11y-{secrets.token_hex(3)}@example.test"; pw = "a11y-test-password-42"
report = {}

def audit(page, name):
    # Judge the settled page: wait for entrance animations (not the endless ambient ones) to finish.
    page.evaluate("() => Promise.all(document.getAnimations().filter(a => a.effect && a.effect.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => null)))")
    page.add_script_tag(path=AXE)
    res = page.evaluate("async (tags) => await axe.run(document, {runOnly:{type:'tag', values: tags}})", TAGS)
    v = [{"id": x["id"], "impact": x["impact"], "help": x["help"], "nodes": len(x["nodes"]),
          "examples": [n["target"][0] if n["target"] else "" for n in x["nodes"][:4]]} for x in res["violations"]]
    report[name] = v
    print(f"\n== {name}: {len(v)} rule(s) violated, {len(res['passes'])} passed")
    for x in v: print(f"  [{x['impact']}] {x['id']} x{x['nodes']}: {x['help']} :: {x['examples']}")

with sync_playwright() as p:
    exe = os.environ.get("CHROME_PATH")
    b = p.chromium.launch(executable_path=exe) if exe else p.chromium.launch()
    pg = b.new_context(viewport={"width": 1440, "height": 900}).new_page()
    pg.goto(WEB, wait_until="networkidle"); audit(pg, "home (signed out)")
    pg.get_by_role("button", name="Create account").click(); audit(pg, "create account form")
    pg.get_by_label("Full name").fill("Ama Mensah"); pg.get_by_label("Organisation name").fill("Accra Logistics")
    pg.get_by_label("Email address").fill(email); pg.get_by_label("Password").fill(pw)
    pg.get_by_role("button", name="Create organisation account").click()
    expect(pg.get_by_text("Verify your email address.", exact=True)).to_be_visible(timeout=10000); audit(pg, "verify-email banner")
    body = subprocess.run(["psql", DB, "-Atc", f"SELECT body_text FROM email_outbox WHERE to_address='{email}' ORDER BY created_at DESC LIMIT 1"], capture_output=True, text=True).stdout
    pg.goto(re.search(r"(http\S+verify_email=[A-Za-z0-9_-]+)", body).group(1), wait_until="networkidle")
    expect(pg.get_by_role("heading", name="Dashboard", exact=True)).to_be_visible(timeout=10000); pg.wait_for_timeout(1000)
    for sec in ["dashboard", "messaging", "inbox", "ussd", "payments", "voice", "contact-centre", "billing", "reseller", "settings"]:
        pg.goto(f"{WEB}/#/{sec}"); pg.wait_for_timeout(1200); audit(pg, f"workspace: {sec}")
    pg.get_by_role("button", name="Sign out").click()
    pg.get_by_role("button", name="Forgot password?").click(); audit(pg, "forgot password")
    # Keyboard-only sign-in: Tab to each field, type, submit with Enter, no mouse.
    k = b.new_context(viewport={"width": 1440, "height": 900}).new_page()
    k.goto(WEB, wait_until="networkidle")
    k.locator("#auth-email").scroll_into_view_if_needed()
    k.evaluate("document.activeElement && document.activeElement.blur()")
    reached = None
    for i in range(80):
        k.keyboard.press("Tab")
        if k.evaluate("document.activeElement && document.activeElement.id") == "auth-email": reached = i + 1; break
    ok = reached is not None
    if ok:
        k.keyboard.type(email); k.keyboard.press("Tab"); k.keyboard.type(pw)
        outline = k.evaluate("getComputedStyle(document.activeElement).borderColor")
        k.keyboard.press("Enter")
        try: expect(k.get_by_text("Welcome, Ama Mensah", exact=True)).to_be_visible(timeout=10000)
        except Exception: ok = False
    report["keyboard-only sign-in"] = [] if ok else [{"id": "keyboard-sign-in", "impact": "serious", "help": "Could not sign in with keyboard only", "nodes": 1, "examples": []}]
    print(f"\n== keyboard-only sign-in: {'PASS' if ok else 'FAIL'} (email field reached after {reached} Tab presses; focused border {outline if ok else '-'})")
    m = b.new_context(viewport={"width": 390, "height": 844}, is_mobile=True).new_page()
    m.goto(WEB, wait_until="networkidle"); audit(m, "home (mobile 390px)")
    b.close()

blocking = sum(1 for v in report.values() for x in v if x["impact"] in ("serious", "critical"))
total = sum(len(v) for v in report.values())
print(f"\nSUMMARY: {total} violated rule instance(s) across {len(report)} views; {blocking} serious/critical")
with open(os.environ.get("A11Y_JSON", "/tmp/a11y.json"), "w") as f: json.dump(report, f, indent=2)
sys.exit(1 if blocking else 0)
