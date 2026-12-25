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
import sys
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
                if base64.b64decode(line.split()[2]) == b"\0account\0wrong-fixture":
                    stream.write(b"535 login failed\r\n")
                    continue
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


class Inbox(socketserver.BaseRequestHandler):
    """A deliberately narrow IMAP server: no writable select, no message reads."""
    def handle(self):
        sock = self.request
        sock.settimeout(8)
        secure = self.server.mode == "implicit"
        if secure:
            sock = self.server.context.wrap_socket(sock, server_side=True)
        stream = sock.makefile("rwb", buffering=0)
        stream.write(b"* OK test inbox\r\n")
        logged_in, selected = False, False
        while line := stream.readline():
            tag, command, *args = line.rstrip().split()
            if command == b"CAPABILITY":
                stream.write(b"* CAPABILITY IMAP4rev1 STARTTLS\r\n")
            elif command == b"STARTTLS":
                assert not secure
                stream.write(tag+b" OK start TLS\r\n")
                stream.close()
                sock = self.server.context.wrap_socket(sock, server_side=True)
                stream = sock.makefile("rwb", buffering=0)
                secure = True
                continue
            elif command == b"LOGIN":
                assert secure
                if args[0] == b"invalid-fixture":
                    stream.write(tag+b" NO login failed\r\n")
                    continue
                assert args == [b"account-imap", b'"fixture-only"']
                logged_in = True
                self.server.logins += 1
            elif command == b"EXAMINE":
                assert logged_in and args == [b"INBOX"]
                selected = True
                stream.write(b"* 1 EXISTS\r\n")
            elif command == b"UID":
                assert selected and args[:3] == [b"SEARCH", b"HEADER", b"Message-ID"]
                assert len(args) == 4 and len(self.server.smtp.messages) == 1
                assert args[3].decode() == '"' + str(self.server.smtp.messages[0]["Message-ID"]) + '"'
                self.server.queries += 1
                # Simulate delayed delivery. Checking again must never resubmit SMTP.
                stream.write(b"* SEARCH\r\n" if self.server.queries == 1 else b"* SEARCH 17\r\n")
            elif command == b"LOGOUT":
                stream.write(b"* BYE logout\r\n"+tag+b" OK logout\r\n")
                break
            else:
                raise AssertionError("unexpected IMAP operation")
            stream.write(tag+b" OK complete\r\n")
        stream.close()
        sock.close()


def test():
    admin = "--admin" in sys.argv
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
        servers, inboxes = {}, {}
        for mode in ("implicit", "starttls"):
            server = stack.enter_context(socketserver.TCPServer(("127.0.0.1", 0), Mailbox))
            server.mode, server.context, server.messages, server.logins = mode, ctx, [], 0
            threading.Thread(target=server.serve_forever, daemon=True).start()
            stack.callback(server.shutdown)
            servers[mode] = server
            if admin:
                inbox = stack.enter_context(socketserver.TCPServer(("127.0.0.1", 0), Inbox))
                inbox.mode, inbox.context, inbox.smtp = mode, ctx, server
                inbox.logins = inbox.queries = 0
                threading.Thread(target=inbox.serve_forever, daemon=True).start()
                stack.callback(inbox.shutdown)
                inboxes[mode] = inbox
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            port = probe.getsockname()[1]
        origin = "http://127.0.0.1:" + str(port)
        env.update(DB_HOST=host, DB_PORT=env["TEAM_TEST_PORT"], DB_NAME=env["TEAM_TEST_DATABASE"],
                   DB_USER=env["TEAM_TEST_USER"], TEAM_TEST_URL=origin,
                   TEAM_TEST_SMTP_PORTS=json.dumps({k: v.server_address[1] for k, v in servers.items()}),
                   TEAM_TEST_IMAP_PORTS=json.dumps({k: v.server_address[1] for k, v in inboxes.items()}),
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
            if admin:
                subprocess.run(["node", "scripts/test-mail-admin.cjs"], env=env, check=True, timeout=240)
                for mode, server in servers.items():
                    assert len(server.messages) == 1
                    message = server.messages[0]
                    assert str(message["From"]) == str(message["To"]) == "sender@example.invalid"
                    assert not message["Cc"] and not message["Bcc"]
                    assert "邮箱测试" in str(message["Subject"])
                    assert "/invite" not in message.get_content() and "fixture-only" not in message.get_content()
                    assert inboxes[mode].queries == 2 and inboxes[mode].logins >= 4
                    print(mode, "one self-test only, read-only delayed receipt matched")
                return
            subprocess.run(["node", "scripts/test-team-rights.cjs", "--browser", "--smtp"], env=env, check=True, timeout=240)
            for mode, server in servers.items():
                # Save preflight, explicit verification, ordinary invitation and activation.
                # A limited member also sends one task invitation on the last configured endpoint.
                task_mail = int(mode == "starttls")
                assert server.logins == 4 + task_mail and len(server.messages) == 2 + task_mail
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
                if task_mail:
                    task = server.messages[2]
                    assert str(task["From"]) == "sender@example.invalid"
                    assert re.fullmatch(r"browser-assignee-[a-z0-9]+@example\.invalid", str(task["To"]))
                    assert not task["Cc"] and not task["Bcc"]
                    body = task.get_content()
                    assert "光纤接入 · 任务分配" in body and "受限成员" in body and "负责 1 项任务" in body
                    assert public + "/invite#" in body and "核对设备清单" not in body
                    print("One personal task invitation delivered to the loopback mailbox")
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
