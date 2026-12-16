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
            activation = data.get("activation", False)
            message["Subject"] = ("请激活账号 · " if activation else "邀请加入 ") + data["team"]
            scope = ("项目「" + data["project"] + "」 · " + data["right"]
                     if data.get("project") else "加入工作区后，项目访问权限由管理员另行分配。")
            if activation:
                text = "「" + data["team"] + "」已为你创建账号。\n" + scope
                text += "\n\n打开下方链接设置密码即可激活账号，查看分配给你的任务。以后可用本邮箱和密码登录。"
            else:
                text = "你收到了加入「" + data["team"] + "」的邀请。\n" + scope
                text += "\n\n请使用受邀邮箱打开链接，注册或用已有账号的密码接受邀请。"
            message.set_content(text + "链接自生成起 7 天内有效。\n\n" + data["url"] +
                                "\n\n如果你不认识邀请方，请忽略此邮件，不要转发链接。")
            smtp.send_message(message)

if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, smtplib.SMTPException):
        sys.exit(1)
