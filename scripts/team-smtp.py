"""Read one bounded SMTP operation from the application over stdin."""
import json
import smtplib
import ssl
import sys
from email.message import EmailMessage

def main():
    data = json.load(sys.stdin)
    context = ssl.create_default_context()
    host, port = data["host"], data["port"]
    if data["tls"] == "implicit":
        smtp = smtplib.SMTP_SSL(host, port, timeout=8, context=context)
    else:
        smtp = smtplib.SMTP(host, port, timeout=8)
    with smtp:
        if data["tls"] == "starttls":
            smtp.starttls(context=context)
        smtp.login(data["username"], data["password"])
        if "recipient" in data:
            message = EmailMessage()
            message["From"] = data["sender"]
            message["To"] = data["recipient"]
            message["Subject"] = "邀请加入 " + data["team"]
            message.set_content("你收到了加入「" + data["team"] + "」的邀请。请在 7 天内打开链接注册或登录。\n\n" + data["url"])
            smtp.send_message(message)

if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, smtplib.SMTPException):
        sys.exit(1)
