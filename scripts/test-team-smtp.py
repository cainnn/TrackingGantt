"""Run the team browser tests against a private Next app and two loopback SMTP sinks."""
import base64
import contextlib
import email
import email.policy
import http.client
import json
import os
import re
import socket
import socketserver
import ssl
import subprocess
import tempfile
import threading
import time
from pathlib import Path


class Mailbox(socketserver.BaseRequestHandler):
    def handle(self):
        sock = self.request
        sock.settimeout(8)
        context = self.server.context
        secure = self.server.mode == "implicit"
        if secure:
            sock = context.wrap_socket(sock, server_side=True)
        stream = sock.makefile("rwb", buffering=0)
        stream.write(b"220 localhost\r\n")
        authenticated = False
        while line := stream.readline():
            command = line.decode().split()[0].upper()
            if command == "EHLO":
                stream.write(b"250-localhost\r\n250-STARTTLS\r\n250 AUTH PLAIN\r\n")
            elif command == "STARTTLS":
                assert not secure
                stream.write(b"220 starting TLS\r\n")
                stream.close()
                sock = context.wrap_socket(sock, server_side=True)
                stream = sock.makefile("rwb", buffering=0)
                secure = True
            elif command == "AUTH":
                assert secure
                assert base64.b64decode(line.split()[2]) == b"\0account\0fixture-only"
                authenticated = True
                self.server.logins += 1
                stream.write(b"235 authenticated\r\n")
            elif command in ("MAIL", "RCPT"):
                assert authenticated and b"@example.invalid>" in line
                stream.write(b"250 accepted\r\n")
            elif command == "DATA":
                assert authenticated
                stream.write(b"354 send message\r\n")
                chunks = []
                while True:
                    data = stream.readline()
                    if data == b".\r\n":
                        break
                    assert data and len(chunks) < 1024
                    chunks.append(data)
                self.server.messages.append(email.message_from_bytes(b"".join(chunks), policy=email.policy.default))
                stream.write(b"250 queued\r\n")
            elif command == "QUIT":
                stream.write(b"221 bye\r\n")
                break
            else:
                raise AssertionError("unexpected SMTP operation")
        stream.close()
        sock.close()


def test():
    env = os.environ.copy()
    assert re.fullmatch(r"[a-z0-9_]+_test", env["TEAM_TEST_DATABASE"])
    host = env.get("TEAM_TEST_SOCKET", "127.0.0.1")
    assert host == "127.0.0.1" or Path(host).is_absolute()
    with contextlib.ExitStack() as stack:
        folder = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        crt, key = folder / "cert.pem", folder / "key.pem"
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                        "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost",
                        "-keyout", key, "-out", crt], check=True, capture_output=True)
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(crt, key)
        servers = {}
        for mode in ("implicit", "starttls"):
            server = stack.enter_context(socketserver.TCPServer(("127.0.0.1", 0), Mailbox))
            server.mode, server.context, server.messages, server.logins = mode, ctx, [], 0
            threading.Thread(target=server.serve_forever, daemon=True).start()
            stack.callback(server.shutdown)
            servers[mode] = server
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            port = probe.getsockname()[1]
        origin = "http://127.0.0.1:" + str(port)
        env.update(DB_HOST=host, DB_PORT=env["TEAM_TEST_PORT"], DB_NAME=env["TEAM_TEST_DATABASE"],
                   DB_USER=env["TEAM_TEST_USER"], TEAM_TEST_URL=origin,
                   TEAM_TEST_SMTP_PORTS=json.dumps({k: v.server_address[1] for k, v in servers.items()}),
                   SSL_CERT_FILE=str(crt), TEAM_MAIL_SENDER="sender@example.invalid",
                   TEAM_TEST_SENDER="sender@example.invalid", NEXT_TELEMETRY_DISABLED="1")
        env.pop("TEAM_PREVIEW_DIR", None)
        proc = subprocess.Popen(["node", "node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1",
                                 "--port", str(port)], env=env, stdout=subprocess.DEVNULL)
        try:
            for _ in range(80):
                if proc.poll() is not None:
                    raise RuntimeError("Test app failed to start")
                with contextlib.closing(http.client.HTTPConnection("127.0.0.1", port, timeout=4)) as conn:
                    try:
                        conn.request("GET", "/login")
                        if conn.getresponse().status == 200:
                            break
                    except OSError:
                        pass
                time.sleep(.15)
            else:
                raise RuntimeError("Test app was not ready")
            subprocess.run(["node", "scripts/test-team-rights.cjs", "--browser", "--smtp"], env=env, check=True, timeout=240)
            for mode, server in servers.items():
                assert server.logins == 3 and len(server.messages) == 2
                message = server.messages[0]
                assert str(message["From"]) == "sender@example.invalid"
                assert re.fullmatch(r"delivery-[a-z0-9]+@example\.invalid", str(message["To"]))
                body = message.get_content()
                public = origin if mode == "implicit" else "https://gantt.example.invalid"
                assert public + "/invite#" in body and "受限成员" in body and "城域网扩容" in body
                activation = server.messages[1]
                assert str(activation["From"]) == "sender@example.invalid"
                assert re.fullmatch(r"activate-" + mode + r"-[a-z0-9]+@example\.invalid", str(activation["To"]))
                assert "请激活账号" in str(activation["Subject"])
                text = activation.get_content()
                assert "城域网扩容" in text and "受限成员" in text and "设置密码" in text
                assert public + "/invite#" in text and "注册" not in text and "fixture-only" not in text
                print(mode, "one scoped invitation and one activation accepted by loopback server")
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()


if __name__ == "__main__":
    test()
