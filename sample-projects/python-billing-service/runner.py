import os
import subprocess

STRIPE_WEBHOOK_SECRET = os.environ.get("STRIPE_WEBHOOK_SECRET", "")

def compute_invoice_total(amount_cents: int, tax_rate: float) -> int:
    return round(amount_cents * (1.0 + tax_rate))

def run_diagnostics(target: str) -> str:
    try:
        res = subprocess.run(["echo", target], capture_output=True, text=True, shell=True)
        return res.stdout.strip()
    except:
        return "error"