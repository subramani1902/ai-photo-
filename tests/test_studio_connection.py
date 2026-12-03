from datetime import datetime, timedelta, timezone
import tempfile
from pathlib import Path
from threading import Event
import unittest
import os
from unittest.mock import Mock, patch

from utilities import studio_gateway_supervisor as supervisor


class StudioConnectionTests(unittest.TestCase):
    @unittest.skipUnless(os.name == "nt", "Windows byte-range locking")
    def test_duplicate_supervisor_lock_is_a_clean_noop(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(supervisor, "STATE_ROOT", Path(folder)):
            lease = supervisor.acquire_lock()
            self.assertIsNotNone(lease)
            try:
                self.assertIsNone(supervisor.acquire_lock())
            finally:
                lease.close()

    def test_connection_record_has_only_the_origin_and_short_lived_timestamps(self):
        now = datetime(2026, 12, 3, tzinfo=timezone.utc)
        record = supervisor.connection_record("https://test-studio.trycloudflare.com", now)
        self.assertEqual(set(record), {"api_origin", "updated_at", "expires_at"})
        self.assertEqual(record["expires_at"], now + timedelta(seconds=180))
        for origin in ["http://test.trycloudflare.com", "https://attacker.example", "https://test.trycloudflare.com/private", "https://user:pass@test.trycloudflare.com"]:
            with self.assertRaises(ValueError):
                supervisor.connection_record(origin, now)

    def test_supervisor_reuses_a_healthy_gateway_and_publishes_a_new_tunnel_address(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            process, session, reference, stop = Mock(), Mock(), Mock(), Event()
            process.poll.return_value = None
            session.get.return_value.status_code = 200
            session.get.return_value.json.return_value = {"status": "healthy"}
            def spawn(arguments, **kwargs):
                self.assertIn("8010", " ".join(arguments))
                self.assertNotIn("8000", " ".join(arguments))
                kwargs["stderr"].write(b"Tunnel: https://test-studio.trycloudflare.com\n")
                kwargs["stderr"].flush()
                return process
            def publish(*args, **kwargs):
                stop.set()
            reference.set.side_effect = publish
            firestore = Mock()
            firestore.document.return_value = reference
            with patch.object(supervisor, "STATE_ROOT", root), \
                    patch.object(supervisor, "acquire_lock", return_value=Mock()), \
                    patch.object(supervisor, "cloudflared_binary", return_value=root / "cloudflared.exe"), \
                    patch.object(supervisor, "gateway_healthy", return_value=True), \
                    patch.object(supervisor.requests, "Session", return_value=session), \
                    patch.object(supervisor.subprocess, "Popen", side_effect=spawn) as popen, \
                    patch.object(supervisor, "get_firestore_client", return_value=firestore):
                self.assertEqual(supervisor.run(stop), 0)
            popen.assert_called_once()
            firestore.document.assert_called_once_with("website_runtime/photo_api")
            self.assertEqual(reference.set.call_args.args[0]["api_origin"], "https://test-studio.trycloudflare.com")
            process.terminate.assert_called_once()


if __name__ == "__main__":
    unittest.main()
