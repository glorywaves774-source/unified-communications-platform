"""Browser E2E for the compliance register (Platform Owner only), with an axe accessibility audit.

Start the dev server with PLATFORM_OWNER_EMAIL set to the same value as this script's OWNER_EMAIL env,
and DATABASE_URL pointing at the same DB (used to read the email outbox and create a TEST requirement).

Note: when running several browser suites back to back from one machine, start the dev server with
API_RATE_LIMIT_PER_MINUTE=5000, otherwise the platform's own per-IP limit (240/min) correctly starts refusing requests.
"""
import os, re, secrets, subprocess, sys
from playwright.sync_api import sync_playwright, expect

WEB = os.environ.get("WEB_URL", "http://localhost:5173")
DB = os.environ.get("DATABASE_URL", "postgresql://ucp_api:ucp_api_dev_password@localhost:5432/ucp_dev")
OWNER = os.environ["OWNER_EMAIL"]; PW = "compliance-browser-password-1"
AXE = os.path.join(os.path.dirname(__file__), "..", "..", "node_modules", "axe-core", "axe.min.js")
code = f"TEST-UI-{secrets.token_hex(3)}"; title = f"Browser test requirement {code}"
results = []
def check(name, ok): results.append((name, bool(ok))); print(("PASS " if ok else "FAIL ") + name, flush=True)
def psql(sql): return subprocess.run(["psql", DB, "-Atc", sql], capture_output=True, text=True, check=True).stdout.strip()
psql(f"INSERT INTO compliance_requirements(code,title,authority,category,description) VALUES('{code}','{title}','Test authority','licensing','Created by the browser test')")

def register(page, email, name):
    page.goto(WEB, wait_until="networkidle"); page.get_by_role("button", name="Create account").click()
    page.get_by_label("Full name").fill(name); page.get_by_label("Organisation name").fill("Test Org")
    page.get_by_label("Email address").fill(email); page.get_by_label("Password").fill(PW)
    page.get_by_role("button", name="Create organisation account").click()
    expect(page.get_by_text("Verify your email address.", exact=True)).to_be_visible(timeout=10000)
    body = psql(f"SELECT body_text FROM email_outbox WHERE to_address='{email}' ORDER BY created_at DESC LIMIT 1")
    page.goto(re.search(r"(http\S+verify_email=[A-Za-z0-9_-]+)", body).group(1), wait_until="networkidle")
    expect(page.get_by_role("heading", name="Dashboard", exact=True)).to_be_visible(timeout=10000)

with sync_playwright() as p:
    exe = os.environ.get("CHROME_PATH")
    b = p.chromium.launch(executable_path=exe) if exe else p.chromium.launch()
    other = b.new_context(viewport={"width": 1440, "height": 900}).new_page()
    register(other, f"customer-{secrets.token_hex(3)}@example.test", "Kofi Customer")
    check("ordinary customer does not see the compliance register", other.get_by_role("link", name="Compliance").count() == 0 and other.get_by_text("REGULATORY READINESS").count() == 0)

    pg = b.new_context(viewport={"width": 1440, "height": 900}).new_page()
    register(pg, OWNER, "Platform Owner")
    pg.get_by_role("navigation").get_by_role("link", name="Compliance").click()
    panel = pg.locator(".compliance-panel")
    expect(panel).to_be_visible(timeout=10000); check("Platform Owner sees the compliance register", True)
    expect(panel.get_by_text("Not ready for commercial launch")).to_be_visible(timeout=10000); check("register shows not ready for commercial launch", True)
    check("seeded NCA requirement listed", panel.get_by_text("Confirm NCA authorisation for each intended service").count() == 1)
    panel.get_by_role("button", name=re.compile(re.escape(title))).click()
    expect(panel.get_by_label("Status")).to_be_visible(timeout=10000)
    panel.get_by_label("Status").select_option("approved"); panel.get_by_label("Reference / licence number").fill("NCA/TEST/42")
    panel.get_by_label("Approved").fill("2026-11-01"); panel.get_by_role("button", name="Save requirement").click()
    expect(panel.get_by_text("Add at least one evidence record before marking this approved.")).to_be_visible(timeout=10000)
    check("approval without evidence is refused with a clear message", True)
    panel.get_by_label("Document title").fill("Signed authorisation letter"); panel.get_by_label("Where it is kept").fill("Compliance drive / NCA / letter.pdf")
    panel.get_by_role("button", name="Record evidence").click()
    expect(panel.get_by_text("Evidence recorded.")).to_be_visible(timeout=10000); check("evidence recorded", True)
    panel.get_by_label("Next action").fill("Diary renewal reminder"); panel.get_by_label("Owner").fill("Compliance Officer")
    panel.get_by_role("button", name="Add action").click()
    expect(panel.get_by_text("Diary renewal reminder")).to_be_visible(timeout=10000); check("action added", True)
    panel.get_by_label("Status").select_option("approved"); panel.get_by_label("Reference / licence number").fill("NCA/TEST/42")
    panel.get_by_label("Approved").fill("2026-11-01"); panel.get_by_role("button", name="Save requirement").click()
    expect(panel.get_by_text("Requirement updated.")).to_be_visible(timeout=10000)
    item = panel.get_by_role("button", name=re.compile(re.escape(title)))
    expect(item.get_by_text("Approved", exact=True)).to_be_visible(timeout=10000); check("requirement approved once evidence exists", True)
    panel.get_by_text("History").click(); check("history shows audited changes", panel.get_by_text("requirement updated").count() >= 1)
    panel.screenshot(path=os.path.join(os.path.dirname(__file__), "screenshots", "compliance-register.png"))
    pg.evaluate("() => Promise.all(document.getAnimations().filter(a => a.effect && a.effect.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => null)))")
    pg.add_script_tag(path=AXE)
    v = pg.evaluate("async () => (await axe.run(document.querySelector('.compliance-panel'), {runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}})).violations.map(x => x.id + ' x' + x.nodes.length)")
    print("axe violations in compliance panel:", v); check("compliance panel has 0 axe WCAG A/AA violations", len(v) == 0)
    b.close()

# Clean up this run's TEST requirement (audit events stay: the audit log is append-only).
psql(f"DELETE FROM compliance_evidence WHERE requirement_id=(SELECT id FROM compliance_requirements WHERE code='{code}')")
psql(f"DELETE FROM compliance_requirements WHERE code='{code}'")
check("test requirement cleaned up", psql(f"SELECT count(*) FROM compliance_requirements WHERE code='{code}'") == "0")

failed = [n for n, ok in results if not ok]
print(f"{len(results)-len(failed)}/{len(results)} compliance browser checks passed")
sys.exit(1 if failed else 0)
