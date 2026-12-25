"""One server-selected mail operation over stdin. Never print credentials or mail."""
import imaplib
import json
import smtplib
import ssl
import sys
from datetime import datetime, timezone
from email.message import EmailMessage
from email.utils import format_datetime


def test_message_id(data):
    return "<gantt-" + data["testId"] + "@" + data["sender"].rsplit("@", 1)[1] + ">"


def check_inbox(data, context):
    host, port = data["host"], data["port"]
    if data["tls"] == "implicit":
        client = imaplib.IMAP4_SSL(host, port, ssl_context=context, timeout=8)
    else:
        client = imaplib.IMAP4(host, port, timeout=8)
    with client:
        if data["tls"] == "starttls":
            client.starttls(ssl_context=context)
        client.login(data["username"], data["password"])
        if client.select("INBOX", readonly=True)[0] != "OK":
            sys.exit(5)
        if "testId" in data:
            status, matches = client.uid("SEARCH", None, "HEADER", "Message-ID",
                                         '"' + test_message_id(data) + '"')
            if status != "OK":
                sys.exit(5)
            if not matches or not matches[0]:
                sys.exit(10)


def send_self_test(smtp, data):
    message = EmailMessage()
    sender = data["sender"]
    test = data["testId"][:8].upper()
    message["From"] = sender
    message["To"] = sender
    message["Date"] = format_datetime(datetime.now(timezone.utc))
    message["Message-ID"] = test_message_id(data)
    message["Subject"] = "【跟踪甘特图】邮箱测试 " + test
    message.set_content("这是一封来自跟踪甘特图的测试邮件，用于确认邮箱可以正常收发。\n\n"
                        "测试编号 " + test + "\n\n无需回复或进行任何操作。", cte="base64")
    smtp.send_message(message, from_addr=sender, to_addrs=[sender])

def main():
    data = json.load(sys.stdin)
    context = ssl.create_default_context()
    if data.get("imap"):
        return check_inbox(data, context)
    host, port = data["host"], data["port"]
    if data["tls"] == "implicit":
        smtp = smtplib.SMTP_SSL(host, port, timeout=8, context=context)
    else:
        smtp = smtplib.SMTP(host, port, timeout=8)
    with smtp:
        if data["tls"] == "starttls":
            smtp.starttls(context=context)
        smtp.login(data["username"], data["password"])
        if "testId" in data:
            send_self_test(smtp, data)
        elif "recipient" in data:
            message = EmailMessage()
            message["From"] = data["sender"]
            message["To"] = data["recipient"]
            message["Date"] = format_datetime(datetime.now(timezone.utc))
            if data.get("messageId"):
                message["Message-ID"] = test_message_id({"testId": data["messageId"], "sender": data["sender"]})
            activation = data.get("activation", False)
            handoff = activation and data.get("handoff") and data.get("project")
            message["Subject"] = ("请激活个人账号并接管项目 · " + data["project"] if handoff
                                  else ("请激活账号 · " if activation else "邀请加入 ") + data["team"])
            scope = ("项目「" + data["project"] + "」 · " + data["right"]
                     if data.get("project") else "加入工作区后，项目访问权限由管理员另行分配。")
            if handoff:
                text = "「" + data["team"] + "」邀请你成为「" + data["project"] + "」的项目所有者。"
                text += "\n\n请打开下方链接，设置个人密码并确认接管。原有任务分配、历史记录和已登记工时将保持不变。\n\n"
            elif activation:
                text = "「" + data["team"] + "」已为你创建账号。\n" + scope
                text += "\n\n打开下方链接设置密码即可激活账号，查看分配给你的任务。以后可用本邮箱和密码登录。"
            else:
                text = "你收到了加入「" + data["team"] + "」的邀请。\n" + scope
                if data.get("taskCount"):
                    text += "\n接受后将负责 " + str(data["taskCount"]) + " 项任务，可在「我的任务」中查看。"
                text += "\n\n请使用受邀邮箱打开链接，注册或用已有账号的密码接受邀请。"
            message.set_content(text + "链接自生成起 7 天内有效。\n\n" + data["url"] +
                                "\n\n如果你不认识邀请方，请忽略此邮件，不要转发链接。")
            smtp.send_message(message)

if __name__ == "__main__":
    try:
        main()
    except smtplib.SMTPAuthenticationError:
        sys.exit(2)
    except ssl.SSLCertVerificationError:
        sys.exit(3)
    except TimeoutError:
        sys.exit(4)
    except imaplib.IMAP4.error:
        sys.exit(5)
    except (OSError, ValueError, smtplib.SMTPException):
        sys.exit(1)
