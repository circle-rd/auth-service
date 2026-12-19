"""Environment helpers: malformed values must fail at boot."""

import os
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(os.environ.get("GATEWAY_DIR", "/gateway"))))

import env  # noqa: E402


class EnvFloat(unittest.TestCase):
    def test_non_finite_values_are_rejected(self) -> None:
        for raw in ("nan", "inf", "-inf", "Infinity"):
            with self.subTest(raw=raw):
                os.environ["LITELLM_TEST_FLOAT"] = raw
                try:
                    with self.assertRaises(RuntimeError) as raised:
                        env.env_float("LITELLM_TEST_FLOAT", 1.0)
                finally:
                    del os.environ["LITELLM_TEST_FLOAT"]
                self.assertEqual(str(raised.exception), "LITELLM_TEST_FLOAT must be a finite number")


if __name__ == "__main__":
    unittest.main()
