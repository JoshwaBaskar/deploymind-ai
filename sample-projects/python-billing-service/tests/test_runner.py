import unittest
from runner import compute_invoice_total

class TestBillingRunner(unittest.TestCase):
    def test_invoice_total(self):
        self.assertEqual(compute_invoice_total(1000, 0.1), 1100)

if __name__ == "__main__":
    unittest.main()