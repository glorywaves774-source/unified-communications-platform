"""Browser E2E for v14 account security (G09): verification, two-step sign-in, password reset.

Requires `npm run dev` (EMAIL_TRANSPORT=outbox) against a migrated DB, plus psql on PATH to read
the local email outbox. Env: DATABASE_URL (default: the local docker ucp_api URL).
  python tests/browser/account_security_flow.py

Note: when running several browser suites back to back from one machine, start the dev server with
API_RATE_LIMIT_PER_MINUTE=5000, otherwise the platform's own per-IP limit (240/min) correctly starts refusing requests.
"""
import base64, hashlib, hmac, os, re, secrets, struct, subprocess, sys, time
from playwright.sync_api import sync_playwright, expect

WEB = os.environ.get("WEB_URL", "http://localhost:5173")
DB = os.environ.get("DATABASE_URL", "postgresql://ucp_api:ucp_api_dev_password@localhost:5432/ucp_dev")
OUT = os.path.join(os.path.dirname(__file__), "screenshots"); os.makedirs(OUT, exist_ok=True)
email = f"e2e-{secrets.token_hex(4)}@example.test"; pw = "browser-test-password-42"; pw2 = "browser-reset-password-77"
results = []
def check(name, ok):
    results.append((name, bool(ok))); print(("PASS " if ok else "FAIL ") + name, flush=True)

def latest_link(param):
    sql = f"SELECT body_text FROM email_outbox WHERE lower(to_address)=lower('{email}') AND body_text LIKE '%{param}=%' ORDER BY created_at DESC LIMIT 1"
    body = subprocess.run(["psql", DB, "-Atc", sql], capture_output=True, text=True, check=True).stdout
    m = re.search(r"(https?://\S+[?&]" + param + r"=[A-Za-z0-9_-]+)", body)
    assert m, f"no {param} email"; return m.group(1)

def totp(secret_b32, offset_steps=0):
    key = base64.b32decode(secret_b32 + "=" * (-len(secret_b32) % 8))
    mac = hmac.new(key, struct.pack(">Q", int(time.time() // 30) + offset_steps), hashlib.sha1).digest()
    o = mac[-1] & 15
    return str((struct.unpack(">I", mac[o:o + 4])[0] & 0x7FFFFFFF) % 1_000_000).zfill(6)

with sync_playwright() as p:
    exe = os.environ.get("CHROME_PATH")
    browser = p.chromium.launch(executable_path=exe) if exe else p.chromium.launch()
    page = browser.new_context(viewport={"width": 1440, "height": 900}).new_page()
    page.goto(WEB, wait_until="networkidle")

    # 1. Register -> verification required
    page.get_by_role("button", name="Create account").click()
    page.get_by_label("Full name").fill("Ama Mensah"); page.get_by_label("Organisation name").fill("Accra Logistics")
    page.get_by_label("Email address").fill(email); page.get_by_label("Password").fill(pw)
    page.get_by_role("button", name="Create organisation account").click()
    expect(page.get_by_text("Verify your email address.", exact=True)).to_be_visible(timeout=10000)
    check("registration shows verify-email banner", True)
    check("workspace panels hidden until verified", page.get_by_text("ACCOUNT SECURITY").count() == 0 and page.get_by_text("SHARED WALLET & BILLING").count() == 0)
    page.locator("#account").screenshot(path=f"{OUT}/v14-01-verify-banner.png")

    # 2. Open emailed link -> verified, token removed from the address bar
    page.goto(latest_link("verify_email"), wait_until="networkidle")
    expect(page.get_by_text("Email address verified. Thank you.", exact=True)).to_be_visible(timeout=10000)
    check("verification link verifies the account", True)
    check("token stripped from URL after use", "verify_email" not in page.url)
    expect(page.get_by_role("heading", name="Dashboard", exact=True)).to_be_visible(timeout=10000)
    check("workspace unlocks after verification", page.get_by_role("navigation").get_by_role("link", name="Wallet & billing").count() == 1)
    page.get_by_role("navigation").get_by_role("link", name="Settings & security").click()
    expect(page.get_by_text("ACCOUNT SECURITY")).to_be_visible(timeout=10000)

    # 3. Turn on two-step sign-in
    sec = page.locator(".security-panel")
    sec.get_by_role("button", name="Turn on two-step sign-in").click()
    sec.get_by_label("Confirm your password").fill(pw); sec.get_by_role("button", name="Continue").click()
    expect(sec.get_by_alt_text("QR code for your authenticator app")).to_be_visible(timeout=10000)
    secret = sec.get_by_label("Setup key").inner_text().replace(" ", "")
    check("QR code and manual key shown", len(secret) == 32)
    sec.screenshot(path=f"{OUT}/v14-02-mfa-setup.png")
    sec.get_by_label("6-digit code from your authenticator app").fill(totp(secret))
    sec.get_by_role("button", name="Turn on", exact=True).click()
    expect(sec.get_by_text("Save these recovery codes now.")).to_be_visible(timeout=10000)
    codes = [c.strip() for c in sec.locator(".recovery-codes code").all_inner_texts()]
    check("10 recovery codes shown once", len(codes) == 10)
    sec.screenshot(path=f"{OUT}/v14-03-recovery-codes.png")
    sec.get_by_role("button", name="I have saved them").click()
    expect(sec.get_by_text("10 recovery codes left")).to_be_visible(timeout=10000); check("status shows On", True)

    # 4. Sign out, sign in: second step required, then code works
    page.get_by_role("button", name="Sign out").click()
    page.get_by_label("Email address").fill(email); page.get_by_label("Password").fill(pw)
    page.get_by_role("button", name="Sign in securely").click()
    expect(page.get_by_label("Authentication code")).to_be_visible(timeout=10000)
    check("password alone does not sign in", page.get_by_text("Welcome, Ama Mensah").count() == 0)
    page.locator("#account").screenshot(path=f"{OUT}/v14-04-mfa-challenge.png")
    page.get_by_label("Authentication code").fill("000000" if totp(secret, 1) != "000000" else "111111")
    page.get_by_role("button", name="Verify and sign in").click()
    expect(page.get_by_text("That code is not valid.")).to_be_visible(timeout=10000); check("wrong code rejected", True)
    page.get_by_label("Authentication code").fill(totp(secret, 1))
    page.get_by_role("button", name="Verify and sign in").click()
    expect(page.get_by_text("Welcome, Ama Mensah", exact=True)).to_be_visible(timeout=10000); check("correct code signs in", True)

    # 5. Recovery code sign-in
    page.get_by_role("button", name="Sign out").click()
    page.get_by_label("Email address").fill(email); page.get_by_label("Password").fill(pw)
    page.get_by_role("button", name="Sign in securely").click()
    page.get_by_role("button", name="Lost your phone? Use a recovery code").click()
    page.get_by_label("Recovery code").fill(codes[0]); page.get_by_role("button", name="Verify and sign in").click()
    expect(page.get_by_text("Welcome, Ama Mensah", exact=True)).to_be_visible(timeout=10000); check("recovery code signs in", True)
    page.get_by_role("navigation").get_by_role("link", name="Settings & security").click()
    expect(page.get_by_text("9 recovery codes left")).to_be_visible(timeout=10000); check("used recovery code is consumed", True)

    # 6. Forgot password -> reset link -> MFA still required
    page.get_by_role("button", name="Sign out").click()
    page.get_by_role("button", name="Forgot password?").click()
    page.get_by_label("Email address").fill(email); page.get_by_role("button", name="Send reset link").click()
    expect(page.get_by_text("If an account exists for that address")).to_be_visible(timeout=10000); check("forgot-password gives neutral message", True)
    page.goto(latest_link("reset_password"), wait_until="networkidle")
    check("reset token stripped from URL", "reset_password" not in page.url)
    page.get_by_label("New password", exact=True).fill(pw2); page.get_by_label("Confirm new password").fill(pw2)
    page.get_by_role("button", name="Set new password").click()
    expect(page.get_by_text("Password updated. Sign in with your new password.")).to_be_visible(timeout=10000); check("password reset completes", True)
    page.get_by_label("Email address").fill(email); page.get_by_label("Password").fill(pw2)
    page.get_by_role("button", name="Sign in securely").click()
    expect(page.get_by_label("Authentication code")).to_be_visible(timeout=10000); check("reset does not bypass two-step sign-in", True)

    # 7. Mobile layout of the challenge screen
    m = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True).new_page()
    m.goto(WEB, wait_until="networkidle")
    overflow = m.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
    check(f"no horizontal overflow at 390px ({overflow}px)", overflow <= 1)
    browser.close()

failed = [n for n, ok in results if not ok]
print(f"{len(results) - len(failed)}/{len(results)} account-security browser checks passed")
sys.exit(1 if failed else 0)
