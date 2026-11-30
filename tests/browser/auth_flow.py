"""Browser-level authentication test (G07 browser portion, G14 partial).

Requires `npm run dev` running (web :5173, API :4100) against a migrated DB.
  pip install playwright && python -m playwright install chromium
  python tests/browser/auth_flow.py
Screenshots are written to tests/browser/screenshots/.

Note: when running several browser suites back to back from one machine, start the dev server with
API_RATE_LIMIT_PER_MINUTE=5000, otherwise the platform's own per-IP limit (240/min) correctly starts refusing requests.
"""
import os, secrets, sys
from playwright.sync_api import sync_playwright, expect

WEB = os.environ.get("WEB_URL", "http://localhost:5173")
OUT = os.path.join(os.path.dirname(__file__), "screenshots"); os.makedirs(OUT, exist_ok=True)
email = f"browser-{secrets.token_hex(4)}@example.test"; password = "browser-test-password-42"
results = []
def check(name, ok):
    results.append((name, ok)); print(("PASS " if ok else "FAIL ") + name)

with sync_playwright() as p:
    exe = os.environ.get("CHROME_PATH")
    browser = p.chromium.launch(executable_path=exe) if exe else p.chromium.launch()
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    page.goto(WEB, wait_until="networkidle")
    expect(page.get_by_text("API online")).to_be_visible(timeout=10000); check("portal reports API online", True)

    page.get_by_role("button", name="Create account").click()
    page.get_by_label("Full name").fill("Browser Test User")
    page.get_by_label("Organisation name").fill("Browser Test Org")
    page.get_by_label("Email address").fill(email)
    page.get_by_label("Password").fill(password)
    page.get_by_role("button", name="Create organisation account").click()
    expect(page.get_by_text("Welcome, Browser Test User")).to_be_visible(timeout=10000); check("register via UI signs the user in", True)
    page.locator("#account").screenshot(path=f"{OUT}/01-registered-desktop.png")

    storage = page.evaluate("() => JSON.stringify({...localStorage, ...sessionStorage})")
    check("no tokens in localStorage/sessionStorage", "ucp_" not in storage and "token" not in storage.lower())
    js_cookies = page.evaluate("() => document.cookie")
    check("access/refresh cookies are HttpOnly (invisible to JS)", "ucp_access" not in js_cookies and "ucp_refresh" not in js_cookies)
    jar = {c["name"]: c for c in ctx.cookies()}
    check("HttpOnly ucp_access cookie set by server", jar.get("ucp_access", {}).get("httpOnly") is True)

    page.reload(wait_until="networkidle")
    expect(page.get_by_text("Welcome, Browser Test User")).to_be_visible(timeout=10000); check("session survives page reload", True)

    page.get_by_role("button", name="Sign out").click()
    expect(page.get_by_role("button", name="Create account")).to_be_visible(timeout=10000)
    page.reload(wait_until="networkidle")
    check("signed out after reload", page.get_by_text("Welcome, Browser Test User").count() == 0)

    page.get_by_label("Email address").fill(email); page.get_by_label("Password").fill(password)
    page.get_by_role("button", name="Sign in securely").click()
    expect(page.get_by_text("Welcome, Browser Test User")).to_be_visible(timeout=10000); check("sign in via UI", True)

    mobile = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
    m = mobile.new_page(); m.goto(WEB, wait_until="networkidle")
    overflow = m.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
    check(f"no horizontal overflow at 390px (overflow={overflow}px)", overflow <= 1)
    m.screenshot(path=f"{OUT}/02-mobile-390.png")
    browser.close()

failed = [n for n, ok in results if not ok]
print(f"{len(results) - len(failed)}/{len(results)} browser checks passed")
sys.exit(1 if failed else 0)
