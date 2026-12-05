"""Recover the authenticated studio gateway and publish its current temporary origin."""

import argparse
from datetime import datetime, timedelta, timezone
import hashlib
import json
import logging
import os
from pathlib import Path
import re
import subprocess
import sys
from threading import Event

import requests

from app.core.firebase import get_firestore_client
from app.core.firebase_config import PROJECT_ROOT

LOG = logging.getLogger(__name__)
STATE_ROOT = PROJECT_ROOT / ".phase2-deps"
LOCAL_API = "http://127.0.0.1:8010"
TUNNEL_URL = re.compile(r"https://[a-z0-9-]+\.trycloudflare\.com")
CREATE_FLAGS = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0


def validate_tunnel_origin(origin):
    if not isinstance(origin, str) or not TUNNEL_URL.fullmatch(origin):
        raise ValueError("Use the HTTPS origin printed by the studio Quick Tunnel.")
    return origin


def connection_record(origin, now=None):
    now = now or datetime.now(timezone.utc)
    return {"api_origin": validate_tunnel_origin(origin), "updated_at": now,
            "expires_at": now + timedelta(seconds=180)}


def gateway_healthy(session):
    try:
        response = session.get(LOCAL_API + "/health", timeout=(2, 3))
        return response.status_code == 200 and response.json().get("status") == "healthy"
    except (requests.RequestException, ValueError):
        return False


def cloudflared_binary():
    executable = STATE_ROOT / "bin/cloudflared.exe"
    metadata = json.loads((STATE_ROOT / "bin/cloudflared-release.json").read_text(encoding="utf-8"))
    if hashlib.sha256(executable.read_bytes()).hexdigest() != metadata["sha256"]:
        raise ValueError("The installed tunnel executable does not match its saved release checksum.")
    return executable


def acquire_lock():
    import msvcrt
    STATE_ROOT.mkdir(exist_ok=True)
    stream = (STATE_ROOT / "studio-gateway-supervisor.lock").open("a+b")
    try:
        # Windows rejects even reads of another process's locked byte.
        # Treat that as an existing supervisor rather than a startup failure.
        stream.seek(0)
        if not stream.read(1):
            stream.write(b"0"); stream.flush()
        stream.seek(0)
        msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
    except OSError:
        stream.close()
        return None
    return stream


def run(stop=None):
    stop = stop or Event()
    lease = acquire_lock()
    if lease is None:
        LOG.info("The studio connection supervisor is already running")
        return 0
    executable = cloudflared_binary()
    session = requests.Session()
    gateway = tunnel = None
    reference = None
    origin = None
    tick = 0
    public_failures = 0

    def start(arguments, label):
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S-%f")
        stdout = (STATE_ROOT / f"{label}-{stamp}.stdout.log").open("wb")
        stderr_path = STATE_ROOT / f"{label}-{stamp}.stderr.log"
        stderr = stderr_path.open("wb")
        try:
            process = subprocess.Popen(arguments, cwd=PROJECT_ROOT, stdout=stdout, stderr=stderr,
                                       creationflags=CREATE_FLAGS)
        finally:
            # The child keeps its inherited log handles; the supervisor need not retain them.
            stdout.close(); stderr.close()
        LOG.info("Started %s", label)
        return process, stderr_path

    try:
        while not stop.is_set():
            if not gateway_healthy(session):
                if gateway is None or gateway.poll() is not None:
                    gateway, _ = start([sys.executable, "-u", "-B", "-m", "uvicorn", "app.photo_gateway:app",
                                        "--host", "127.0.0.1", "--port", "8010", "--no-access-log"], "studio-gateway")
                stop.wait(5)
                continue
            if tunnel is None or tunnel.poll() is not None:
                tunnel, tunnel_log = start([str(executable), "tunnel", "--url", LOCAL_API,
                                            "--no-autoupdate", "--protocol", "http2"], "studio-tunnel")
                origin = None
                tick = 0
                public_failures = 0
                published = False
            if origin is None:
                matches = TUNNEL_URL.findall(tunnel_log.read_text(encoding="utf-8", errors="replace"))
                if matches:
                    origin = matches[-1]
                    LOG.info("Cloudflare assigned a Studio tunnel URL: %s", origin)
                else:
                    stop.wait(2)
                    continue
            if tick % 3 == 0:
                try:
                    response = session.get(origin + "/health", timeout=(4, 8))
                    if response.status_code != 200 or response.json().get("status") != "healthy":
                        raise ValueError("Gateway not reachable through the tunnel")
                except (requests.RequestException, ValueError) as error:
                    public_failures += 1
                    if tick == 0 and public_failures == 1:
                        # Cloudflare can announce the URL before the tunnel is ready.
                        LOG.info("Studio tunnel is still starting (%s); retrying in 5 seconds", type(error).__name__)
                        stop.wait(5)
                        continue
                    LOG.warning("Studio connection check interrupted (%s); retrying", type(error).__name__)
                    if public_failures >= 5 and tunnel.poll() is None:
                        tunnel.terminate()
                        tunnel.wait(timeout=15)
                else:
                    public_failures = 0
                    try:
                        if reference is None:
                            reference = get_firestore_client().document("website_runtime/photo_api")
                        reference.set(connection_record(origin), timeout=10)
                    except Exception as error:
                        LOG.warning("Connection metadata update interrupted (%s); retrying without restarting the tunnel", type(error).__name__)
                    else:
                        if not published:
                            published = True
                            LOG.info("Studio connection is live: %s", origin)
            tick += 1
            stop.wait(15)
    except KeyboardInterrupt:
        LOG.info("Studio connection supervisor stopped")
    finally:
        # Only processes started by this supervisor are stopped. Existing photo services stay running.
        for process in (tunnel, gateway):
            if process is not None and process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    process.kill()
        lease.close()
        session.close()
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Check local readiness without starting any service.")
    args = parser.parse_args()
    STATE_ROOT.mkdir(exist_ok=True)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s",
                        handlers=[logging.StreamHandler(), logging.FileHandler(
                            STATE_ROOT / "studio-supervisor.log", encoding="utf-8")])
    if args.check:
        cloudflared_binary()
        with requests.Session() as session:
            print("Studio API healthy:", gateway_healthy(session))
        print("Firebase connection metadata accessible:", get_firestore_client().document("website_runtime/photo_api").get(timeout=10).exists)
        return 0
    return run()


if __name__ == "__main__":
    raise SystemExit(main())
